import { afterEach, expect, it, spyOn } from "bun:test";
import { ProjectTrustStore } from "@earendil-works/pi-coding-agent";
import { defaultSettings, validateConversationEvent } from "contracts";
import * as piSession from "../../pi/sessions/session";
import { cleanupFixtures, fixture, loadFaux } from "../../pi/test-fixture";
import { createFoundationHandler } from "../foundation";

afterEach(cleanupFixtures);

it("broadcasts saved-answer changes without including answers on the event stream", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const { fauxProvider, fauxAssistantMessage } = await loadFaux();
  const provider = fauxProvider();
  provider.setResponses([
    fauxAssistantMessage(
      [
        {
          type: "toolCall",
          id: "question",
          name: "ask_user",
          arguments: { message: "Question", fields: [{ key: "choice", kind: "text" }] },
        },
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
  const errors: Error[] = [];
  const unused = async () => {
    throw new Error("Unexpected settings action");
  };
  const handler = createFoundationHandler(
    () => ({ type: "foundation-state", appVersion: "1", settings: defaultSettings }),
    () => "http://127.0.0.1:1234",
    (error) => errors.push(error),
    unused,
    root,
    unused,
    unused,
    unused,
    unused,
  );
  const reader = (await handler.app.request("http://127.0.0.1:1234/api/events")).body!.getReader();
  const decoder = new TextDecoder();
  async function next() {
    const event = await reader.read();
    if (event.done) throw new Error("Event stream ended.");
    return decoder.decode(event.value);
  }
  async function change() {
    while (true) {
      const event = await next();
      if (event.startsWith("event: question-recovery-change")) return event;
    }
  }
  try {
    await next();
    await next();
    const opened = await handler.app.request("http://127.0.0.1:1234/api/conversation/open", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ cwd }),
    });
    expect(opened.status).toBe(202);
    const { sessionId } = (await opened.json()) as { sessionId: string };
    while (true) {
      const event = await next();
      if (!event.startsWith("event: conversation-state")) continue;
      const data = event.split("\n").find((line) => line.startsWith("data: "));
      if (!data) throw new Error("Missing state.");
      const state = validateConversationEvent(JSON.parse(data.slice(6)));
      if (state.type === "conversation-state" && state.session?.status === "ready") break;
    }
    const prompt = handler.conversation.prompt(sessionId, "Ask");
    let question;
    let usageEvent;
    while (!question) {
      const event = await Promise.race([
        next(),
        prompt.then(() => {
          throw new Error("Pi finished without asking.");
        }),
      ]);
      if (event.startsWith("event: conversation-context-usage")) {
        const data = event.split("\n").find((line) => line.startsWith("data: "));
        if (!data) throw new Error("Missing usage.");
        usageEvent = validateConversationEvent(JSON.parse(data.slice(6)));
        continue;
      }
      if (!event.startsWith("event: conversation-state")) continue;
      const data = event.split("\n").find((line) => line.startsWith("data: "));
      if (!data) throw new Error("Missing state.");
      const state = validateConversationEvent(JSON.parse(data.slice(6)));
      if (state.type === "conversation-state") question = state.session?.questions?.[0];
    }
    while (!usageEvent) {
      const event = await next();
      if (!event.startsWith("event: conversation-context-usage")) continue;
      const data = event.split("\n").find((line) => line.startsWith("data: "));
      if (!data) throw new Error("Missing usage.");
      usageEvent = validateConversationEvent(JSON.parse(data.slice(6)));
    }
    expect(usageEvent).toMatchObject({ type: "conversation-context-usage", sessionId });
    expect(
      await handler.conversation.respondQuestion({
        sessionId: question.sessionId,
        id: question.id,
        submissionId: "submission",
        response: { outcome: "declined" },
      }),
    ).toEqual({ status: "accepted" });
    expect((await change()).trim()).toBe("event: question-recovery-change\ndata: {}");
    await prompt;
    const saved = await handler.conversation.questionRecovery();
    expect(saved.records).toHaveLength(1);
    expect(await handler.conversation.dismissQuestionRecovery(saved.records[0])).toEqual({
      status: "removed",
    });
    expect((await change()).trim()).toBe("event: question-recovery-change\ndata: {}");
    expect(errors).toEqual([]);
  } finally {
    await reader.cancel();
    await handler.close();
    start.mockRestore();
  }
}, 15_000);
