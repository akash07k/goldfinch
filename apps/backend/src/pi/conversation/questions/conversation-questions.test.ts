import { afterEach, expect, it, spyOn } from "bun:test";
import { join } from "node:path";
import { ProjectTrustStore, SessionManager } from "@earendil-works/pi-coding-agent";
import { createConversationAnnouncements } from "contracts";
import { createConversation } from "../conversation";
import { createQuestionJournal } from "../../extensions/question-journal";
import { createQuestionRequests } from "../../extensions/question-requests";
import * as piSession from "../../sessions/session";
import { cleanupFixtures, fixture, loadFaux } from "../../test-fixture";

afterEach(cleanupFixtures);

it("routes native questions to their owning sessions and continues after answers or cancellation", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const first = SessionManager.create(cwd, join(root, "first"));
  const second = SessionManager.create(cwd, join(root, "second"));
  const { fauxProvider, fauxAssistantMessage } = await loadFaux();
  const providers = new Map([
    [first.getSessionId(), fauxProvider()],
    [second.getSessionId(), fauxProvider()],
  ]);
  for (const [id, provider] of providers) {
    provider.setResponses([
      fauxAssistantMessage(
        [
          {
            type: "toolCall",
            id: `question-${id}`,
            name: "ask_user",
            arguments: {
              message: "Question",
              requestedSchema: {
                fieldOrder: ["reason"],
                properties: { reason: { type: "string", title: "Why?" } },
              },
            },
          },
        ],
        { stopReason: "toolUse" },
      ),
      fauxAssistantMessage("Continuing."),
    ]);
  }
  const original = piSession.startPiSession;
  const start = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
    const result = await original(options);
    const provider = providers.get(options.sessionManager.getSessionId());
    if (result && provider) result.session.agent.streamFunction = provider.provider.streamSimple;
    return result;
  });
  const firstReady = Promise.withResolvers<void>();
  const secondReady = Promise.withResolvers<void>();
  const announcements: string[] = [];
  const observer = createConversationAnnouncements((message) => announcements.push(message));
  const conversation = createConversation(
    (event) => {
      observer.receive(event);
      if (event.type !== "conversation-state") return;
      for (const session of [event.session, ...(event.background ?? [])]) {
        if (!session?.questions?.length) continue;
        if (session.sessionId === first.getSessionId()) firstReady.resolve();
        if (session.sessionId === second.getSessionId()) secondReady.resolve();
      }
    },
    (error) => {
      throw error;
    },
    undefined,
    undefined,
    createQuestionRequests(createQuestionJournal(root), (error) => {
      throw error;
    }),
  );
  try {
    expect(await conversation.open(first)).toBe(true);
    const firstPrompt = conversation.prompt(first.getSessionId(), "First");
    await Promise.race([
      firstReady.promise,
      firstPrompt.then(() => {
        throw new Error("First session finished without asking.");
      }),
    ]);
    const firstRequest = conversation.snapshot().session?.questions?.[0];
    if (!firstRequest) throw new Error("Missing first question.");
    expect(await conversation.open(second)).toBe(true);
    const secondPrompt = conversation.prompt(second.getSessionId(), "Second");
    await Promise.race([
      secondReady.promise,
      secondPrompt.then(() => {
        throw new Error("Second session finished without asking.");
      }),
    ]);
    const secondRequest = conversation.snapshot().session?.questions?.[0];
    if (!secondRequest) throw new Error("Missing second question.");
    expect(
      await conversation.respondQuestion({
        sessionId: secondRequest.sessionId,
        id: firstRequest.id,
        submissionId: "wrong-session",
        response: { outcome: "cancelled" },
      }),
    ).toEqual({ status: "unknown" });
    expect(
      await conversation.respondQuestion({
        sessionId: firstRequest.sessionId,
        id: firstRequest.id,
        submissionId: "first-answer",
        response: {
          outcome: "answered",
          answers: { reason: { kind: "value", value: "Because" } },
        },
      }),
    ).toEqual({ status: "accepted" });
    expect(
      await conversation.respondQuestion({
        sessionId: secondRequest.sessionId,
        id: secondRequest.id,
        submissionId: "second-answer",
        response: { outcome: "cancelled" },
      }),
    ).toEqual({ status: "accepted" });
    await Promise.all([firstPrompt, secondPrompt]);
    expect(announcements.filter((message) => message.includes("Input requested."))).toHaveLength(2);
    for (const [manager, status] of [
      [first, "answered"],
      [second, "cancelled"],
    ] as const) {
      const restored = SessionManager.open(manager.getSessionFile()!, undefined, cwd);
      expect(restored.getBranch()).toContainEqual(
        expect.objectContaining({
          type: "message",
          message: expect.objectContaining({
            role: "toolResult",
            toolName: "ask_user",
            details: expect.objectContaining({
              response: expect.objectContaining({ outcome: status }),
            }),
          }),
        }),
      );
      expect(restored.getBranch().at(-1)).toMatchObject({
        message: { role: "assistant", content: [{ type: "text", text: "Continuing." }] },
      });
    }
  } finally {
    try {
      await conversation.close();
    } finally {
      start.mockRestore();
    }
  }
}, 15_000);

it.each(["stop", "quit"] as const)(
  "keeps the tool after reload and does not resume a question after %s",
  async (interruption) => {
    const { root, cwd, agentDir } = await fixture();
    new ProjectTrustStore(agentDir).set(cwd, true);
    const manager = SessionManager.create(cwd, join(root, "history"));
    const { fauxProvider, fauxAssistantMessage } = await loadFaux();
    const provider = fauxProvider();
    provider.setResponses([
      fauxAssistantMessage(
        [
          {
            type: "toolCall",
            id: "interrupted-question",
            name: "ask_user",
            arguments: {
              message: "Question",
              requestedSchema: {
                fieldOrder: ["reason"],
                properties: { reason: { type: "string", title: "Why?" } },
              },
            },
          },
        ],
        { stopReason: "toolUse" },
      ),
      fauxAssistantMessage("Unexpected continuation."),
    ]);
    const original = piSession.startPiSession;
    const start = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
      const result = await original(options);
      if (result) result.session.agent.streamFunction = provider.provider.streamSimple;
      return result;
    });
    const ready = Promise.withResolvers<void>();
    const conversation = createConversation(
      (event) => {
        if (event.type === "conversation-state" && event.session?.questions?.length)
          ready.resolve();
      },
      (error) => {
        throw error;
      },
      undefined,
      undefined,
      createQuestionRequests(createQuestionJournal(root), (error) => {
        throw error;
      }),
    );
    const reopened = createConversation(
      () => {},
      (error) => {
        throw error;
      },
      undefined,
      undefined,
      createQuestionRequests(createQuestionJournal(root), (error) => {
        throw error;
      }),
    );
    try {
      expect(await conversation.open(manager)).toBe(true);
      await conversation.reload(manager.getSessionId());
      const prompting = conversation.prompt(manager.getSessionId(), "Ask");
      await Promise.race([
        ready.promise,
        prompting.then(() => {
          throw new Error("Pi finished without asking after reload.");
        }),
      ]);
      if (interruption === "stop") {
        await conversation.stop(manager.getSessionId());
        await prompting;
        expect(conversation.snapshot().session?.questions).toEqual([]);
        await conversation.close();
      } else {
        expect(conversation.prepareQuit()).toHaveLength(1);
        conversation.finishEditorQuit(conversation.editorQuitToken());
        await conversation.close();
        await prompting;
      }
      const callsBeforeReopen = provider.state.callCount;
      const restored = SessionManager.open(manager.getSessionFile()!, undefined, cwd);
      expect(await reopened.open(restored)).toBe(true);
      expect(reopened.snapshot().session?.questions ?? []).toEqual([]);
      expect(provider.state.callCount).toBe(callsBeforeReopen);
      expect(restored.getBranch()).not.toContainEqual(
        expect.objectContaining({
          message: expect.objectContaining({
            role: "toolResult",
            toolName: "ask_user",
            details: expect.objectContaining({
              response: expect.objectContaining({ outcome: "answered" }),
            }),
          }),
        }),
      );
      provider.setResponses([fauxAssistantMessage("After reopening.")]);
      await reopened.prompt(restored.getSessionId(), "Continue");
      expect(restored.getBranch().at(-1)).toMatchObject({
        message: { role: "assistant", content: [{ type: "text", text: "After reopening." }] },
      });
    } finally {
      try {
        await conversation.close();
        await reopened.close();
      } finally {
        start.mockRestore();
      }
    }
  },
  15_000,
);
