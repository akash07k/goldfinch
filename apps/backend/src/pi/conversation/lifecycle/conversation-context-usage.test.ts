import { afterEach, expect, it, spyOn } from "bun:test";
import { ProjectTrustStore } from "@earendil-works/pi-coding-agent";
import type { ConversationEvent, ConversationState } from "contracts";
import { createQuestionJournal } from "../../extensions/question-journal";
import { createQuestionRequests } from "../../extensions/question-requests";
import * as piSession from "../../sessions/session";
import { cleanupFixtures, fixture, loadFaux } from "../../test-fixture";
import { createConversation } from "../conversation";

afterEach(cleanupFixtures);

it("publishes the latest Pi context estimate while a tool is waiting", async () => {
  const { root, cwd, agentDir, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const { fauxProvider, fauxAssistantMessage } = await loadFaux();
  const provider = fauxProvider();
  const message = fauxAssistantMessage(
    [
      {
        type: "toolCall",
        id: "question",
        name: "ask_user",
        arguments: { message: "Question", fields: [{ key: "choice", kind: "text" }] },
      },
    ],
    { stopReason: "toolUse" },
  );
  message.usage = {
    input: 1234,
    output: 5,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 1239,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
  provider.setResponses([message, fauxAssistantMessage("Finished.")]);
  const original = piSession.startPiSession;
  const start = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
    const result = await original(options);
    if (result) result.session.agent.streamFunction = provider.provider.streamSimple;
    return result;
  });
  const changed = Promise.withResolvers<{
    event: Extract<ConversationEvent, { type: "conversation-context-usage" }>;
    usage: NonNullable<NonNullable<ConversationState["session"]>["contextUsage"]> | null;
  }>();
  const ready = Promise.withResolvers<void>();
  let assistantEnded = false;
  let beforeAssistant: NonNullable<ConversationState["session"]>["contextUsage"];
  const report = (error: Error) => {
    throw error;
  };
  const conversation = createConversation(
    (event) => {
      if (
        event.type === "conversation-event" &&
        event.event.type === "message_end" &&
        "message" in event.event &&
        typeof event.event.message === "object" &&
        event.event.message !== null &&
        "role" in event.event.message &&
        event.event.message.role === "assistant"
      ) {
        assistantEnded = true;
        beforeAssistant = conversation.snapshot().session?.contextUsage;
      }
      if (assistantEnded && event.type === "conversation-context-usage")
        changed.resolve({ event, usage: conversation.snapshot().session?.contextUsage ?? null });
      if (event.type === "conversation-state" && event.session?.questions?.length) ready.resolve();
    },
    report,
    undefined,
    undefined,
    createQuestionRequests(createQuestionJournal(root), report),
  );
  try {
    expect(await conversation.open(manager)).toBe(true);
    const prompt = conversation.prompt(manager.getSessionId(), "Ask");
    await Promise.race([
      ready.promise,
      prompt.then(() => {
        throw new Error("Pi finished without asking.");
      }),
    ]);
    const { event, usage } = await Promise.race([
      changed.promise,
      Bun.sleep(2000).then(() => {
        throw new Error("Missing context usage update.");
      }),
    ]);
    expect(event).toEqual({
      type: "conversation-context-usage",
      sessionId: manager.getSessionId(),
      contextUsage: usage,
    });
    expect(usage).toMatchObject({ tokens: expect.any(Number), contextWindow: expect.any(Number) });
    expect(usage).not.toEqual(beforeAssistant);
    expect(conversation.snapshot().session?.idle).toBe(false);
    await conversation.stop(manager.getSessionId());
    await prompt;
  } finally {
    await conversation.stop(manager.getSessionId());
    await conversation.close();
    start.mockRestore();
  }
});
