import { afterEach, expect, it, spyOn } from "bun:test";
import { join } from "node:path";
import { ProjectTrustStore, SessionManager } from "@earendil-works/pi-coding-agent";
import { createConversation } from "../conversation";
import { createQuestionJournal } from "../../extensions/question-journal";
import { createQuestionRequests } from "../../extensions/question-requests";
import * as piSession from "../../sessions/session";
import { cleanupFixtures, fixture, loadFaux } from "../../test-fixture";

afterEach(cleanupFixtures);

it("relays a question between sessions only after both approvals", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const source = SessionManager.create(cwd, join(root, "source"));
  const destination = SessionManager.create(cwd, join(root, "destination"));
  const { fauxProvider, fauxAssistantMessage } = await loadFaux();
  const sourceProvider = fauxProvider();
  const destinationProvider = fauxProvider();
  sourceProvider.setResponses([
    fauxAssistantMessage(
      [
        {
          type: "toolCall",
          id: "ask",
          name: "ask_user",
          arguments: {
            message: "Choose",
            requestedSchema: {
              fieldOrder: ["choice"],
              properties: { choice: { type: "string", enum: ["a"] } },
            },
          },
        },
      ],
      { stopReason: "toolUse" },
    ),
    fauxAssistantMessage("Source continued."),
  ]);
  const original = piSession.startPiSession;
  const start = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
    const result = await original(options);
    if (result)
      result.session.agent.streamFunction =
        options.sessionManager.getSessionId() === source.getSessionId()
          ? sourceProvider.provider.streamSimple
          : destinationProvider.provider.streamSimple;
    return result;
  });
  const sourceReady = Promise.withResolvers<void>();
  let approvalReady = Promise.withResolvers<void>();
  const conversation = createConversation(
    (event) => {
      if (event.type !== "conversation-state") return;
      const sessions = [event.session, ...(event.background ?? [])];
      if (
        sessions.some((item) => item?.sessionId === source.getSessionId() && item.questions?.length)
      )
        sourceReady.resolve();
      if (
        sessions.some(
          (item) => item?.sessionId === destination.getSessionId() && item.inputs.length,
        )
      )
        approvalReady.resolve();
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
    expect(await conversation.open(source)).toBe(true);
    const sourcePrompt = conversation.prompt(source.getSessionId(), "Ask.");
    await Promise.race([
      sourceReady.promise,
      sourcePrompt.then(() => {
        throw new Error("Source finished before asking.");
      }),
    ]);
    const question = conversation.snapshot().session?.questions?.[0];
    if (!question) throw new Error("Missing source question.");
    expect(await conversation.open(destination)).toBe(true);
    destinationProvider.setResponses([
      fauxAssistantMessage(
        [{ type: "toolCall", id: "list", name: "list_pending_questions", arguments: {} }],
        { stopReason: "toolUse" },
      ),
      fauxAssistantMessage("Questions listed."),
    ]);
    await conversation.prompt(destination.getSessionId(), "List pending questions.");
    expect(destination.getBranch()).toContainEqual(
      expect.objectContaining({
        type: "message",
        message: expect.objectContaining({
          role: "toolResult",
          toolCallId: "list",
          details: [{ sessionId: source.getSessionId(), requestId: question.id }],
        }),
      }),
    );
    destinationProvider.setResponses([
      fauxAssistantMessage(
        [
          {
            type: "toolCall",
            id: "relay",
            name: "request_question_relay",
            arguments: { sessionId: source.getSessionId(), requestId: question.id },
          },
        ],
        { stopReason: "toolUse" },
      ),
      fauxAssistantMessage("Relay received."),
    ]);
    const relayPrompt = conversation.prompt(destination.getSessionId(), "Request relay.");
    await Promise.race([
      approvalReady.promise,
      relayPrompt.then(() => {
        throw new Error("Relay finished before approval.");
      }),
    ]);
    let approval = conversation.snapshot().session?.inputs[0];
    if (!approval) throw new Error("Missing relay approval.");
    conversation.respond({ sessionId: destination.getSessionId(), id: approval.id, value: true });
    await relayPrompt;
    const result = destination
      .getBranch()
      .find(
        (entry) =>
          entry.type === "message" &&
          entry.message.role === "toolResult" &&
          entry.message.toolCallId === "relay",
      );
    if (result?.type !== "message" || result.message.role !== "toolResult")
      throw new Error("Missing relay result.");
    const details = result.message.details;
    if (!details || typeof details !== "object" || !("relayId" in details))
      throw new Error("Missing relay identity.");
    const relayId = details.relayId;
    if (typeof relayId !== "string") throw new Error("Invalid relay identity.");
    const submission = {
      sessionId: source.getSessionId(),
      id: question.id,
      submissionId: "relay-answer",
      response: {
        outcome: "answered",
        answers: { choice: { kind: "selected", value: "a" } },
      },
    };
    approvalReady = Promise.withResolvers<void>();
    destinationProvider.setResponses([
      fauxAssistantMessage(
        [
          {
            type: "toolCall",
            id: "answer",
            name: "answer_relayed_question",
            arguments: { relayId, submission },
          },
        ],
        { stopReason: "toolUse" },
      ),
      fauxAssistantMessage("Answer sent."),
    ]);
    const answerPrompt = conversation.prompt(destination.getSessionId(), "Propose answer.");
    await Promise.race([
      approvalReady.promise,
      answerPrompt.then(() => {
        throw new Error("Answer finished before approval.");
      }),
    ]);
    approval = conversation.snapshot().session?.inputs[0];
    if (!approval) throw new Error("Missing answer approval.");
    conversation.respond({ sessionId: destination.getSessionId(), id: approval.id, value: true });
    await Promise.all([sourcePrompt, answerPrompt]);
    expect(source.getBranch()).toContainEqual(
      expect.objectContaining({
        type: "message",
        message: expect.objectContaining({
          role: "toolResult",
          toolName: "ask_user",
          details: expect.objectContaining({
            response: submission.response,
            provenance: { kind: "agent", sessionId: destination.getSessionId() },
          }),
        }),
      }),
    );
  } finally {
    try {
      await conversation.close();
    } finally {
      start.mockRestore();
    }
  }
}, 15_000);
