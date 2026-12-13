import { afterEach, expect, it, spyOn } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ProjectTrustStore, SessionManager } from "@earendil-works/pi-coding-agent";
import { createConversation } from "../conversation";
import { createQuestionJournal } from "../../extensions/question-journal";
import { createQuestionRequests } from "../../extensions/question-requests";
import * as piSession from "../../sessions/session";
import { cleanupFixtures, fixture, loadFaux } from "../../test-fixture";

afterEach(cleanupFixtures);

it("records an answered question only after parallel tools settle", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const manager = SessionManager.create(cwd, join(root, "parallel"));
  const release = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  Reflect.set(globalThis, "__goldfinchWaitTool", () => {
    entered.resolve();
    return release.promise;
  });
  await writeFile(
    join(cwd, ".pi", "extensions", "fixture.js"),
    `export default (pi) => pi.registerTool({
      name: "wait_fixture", label: "Wait", description: "Wait",
      parameters: { type: "object", properties: {}, additionalProperties: false },
      async execute() {
        await globalThis.__goldfinchWaitTool();
        return { content: [{ type: "text", text: "Finished" }], details: {} };
      }
    });`,
  );
  const { fauxProvider, fauxAssistantMessage } = await loadFaux();
  const provider = fauxProvider();
  provider.setResponses([
    fauxAssistantMessage(
      [
        {
          type: "toolCall",
          id: "question",
          name: "ask_user",
          arguments: {
            message: "Question",
            fields: [{ key: "reason", kind: "text", title: "Why?" }],
          },
        },
        { type: "toolCall", id: "wait", name: "wait_fixture", arguments: {} },
      ],
      { stopReason: "toolUse" },
    ),
    fauxAssistantMessage("Continuing."),
  ]);
  const original = piSession.startPiSession;
  const start = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
    const result = await original(options);
    if (result) result.session.agent.streamFunction = provider.provider.streamSimple;
    return result;
  });
  const ready = Promise.withResolvers<void>();
  const answered = Promise.withResolvers<void>();
  const conversation = createConversation(
    (event) => {
      if (event.type === "conversation-state" && event.session?.questions?.length) ready.resolve();
      if (
        event.type === "conversation-event" &&
        event.event.type === "tool_execution_end" &&
        "toolName" in event.event &&
        event.event.toolName === "ask_user"
      )
        answered.resolve();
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
    expect(await conversation.open(manager)).toBe(true);
    const prompt = conversation.prompt(manager.getSessionId(), "Ask");
    await Promise.all([ready.promise, entered.promise]);
    const request = conversation.snapshot().session?.questions?.[0];
    if (!request) throw new Error("Missing question.");
    expect(
      await conversation.respondQuestion({
        sessionId: request.sessionId,
        id: request.id,
        submissionId: "answer",
        response: {
          outcome: "answered",
          answers: { reason: { kind: "value", value: "Because" } },
        },
      }),
    ).toEqual({ status: "accepted" });
    await answered.promise;
    const before = SessionManager.open(manager.getSessionFile()!, undefined, cwd);
    expect(before.getBranch()).not.toContainEqual(
      expect.objectContaining({
        message: expect.objectContaining({ role: "toolResult", toolName: "ask_user" }),
      }),
    );
    release.resolve();
    await prompt;
    const after = SessionManager.open(manager.getSessionFile()!, undefined, cwd);
    expect(after.getBranch()).toContainEqual(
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
  } finally {
    release.resolve();
    try {
      await conversation.close();
    } finally {
      start.mockRestore();
      Reflect.deleteProperty(globalThis, "__goldfinchWaitTool");
    }
  }
}, 15_000);

it("marks a stopped question tool as interrupted in the conversation event", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const manager = SessionManager.create(cwd, join(root, "interrupt"));
  const { fauxProvider, fauxAssistantMessage } = await loadFaux();
  const provider = fauxProvider();
  provider.setResponses([
    fauxAssistantMessage(
      [
        {
          type: "toolCall",
          id: "question",
          name: "ask_user",
          arguments: { message: "Question", fields: [] },
        },
      ],
      { stopReason: "toolUse" },
    ),
  ]);
  const original = piSession.startPiSession;
  const start = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
    const result = await original(options);
    if (result) result.session.agent.streamFunction = provider.provider.streamSimple;
    return result;
  });
  const ready = Promise.withResolvers<void>();
  const endings: unknown[] = [];
  const conversation = createConversation(
    (event) => {
      if (event.type === "conversation-state" && event.session?.questions?.length) ready.resolve();
      if (event.type === "conversation-event" && event.event.type === "tool_execution_end")
        endings.push(event.event);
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
    expect(await conversation.open(manager)).toBe(true);
    const prompt = conversation.prompt(manager.getSessionId(), "Ask");
    await ready.promise;
    await conversation.stop(manager.getSessionId());
    await prompt;
    expect(endings).toEqual([
      expect.objectContaining({ toolCallId: "question", isError: false, interrupted: true }),
    ]);
  } finally {
    await conversation.close();
    start.mockRestore();
  }
}, 15_000);
