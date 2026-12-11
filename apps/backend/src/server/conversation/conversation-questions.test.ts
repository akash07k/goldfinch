import { afterEach, expect, it, spyOn } from "bun:test";
import { join } from "node:path";
import { ProjectTrustStore, SessionManager } from "@earendil-works/pi-coding-agent";
import {
  defaultSettings,
  validateConversationEvent,
  validateQuestionFormSubmissionResult,
  type ClassifiedConversationFeedback,
} from "contracts";
import * as piSession from "../../pi/sessions/session";
import { cleanupFixtures, fixture, loadFaux } from "../../pi/test-fixture";
import { createFoundationHandler } from "../foundation";

afterEach(cleanupFixtures);

it("streams a background question and accepts its answer through the conversation API", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const owner = SessionManager.create(cwd, join(root, "owner"));
  const other = SessionManager.create(cwd, join(root, "other"));
  const { fauxProvider, fauxAssistantMessage } = await loadFaux();
  const provider = fauxProvider({ tokensPerSecond: 100, tokenSize: { min: 1, max: 1 } });
  provider.setResponses([
    fauxAssistantMessage(
      [
        {
          type: "toolCall",
          id: "question-call",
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
  const original = piSession.startPiSession;
  const start = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
    const result = await original(options);
    if (result) result.session.agent.streamFunction = provider.provider.streamSimple;
    return result;
  });
  const feedback: ClassifiedConversationFeedback[] = [];
  const selectedAtInput: (string | undefined)[] = [];
  const errors: Error[] = [];
  const unexpected = async () => {
    throw new Error("Unexpected settings action");
  };
  const handler = createFoundationHandler(
    () => ({
      type: "foundation-state",
      appVersion: "0.1.0",
      settings: {
        ...defaultSettings,
        feedback: { events: { input: { speech: false, sound: true } } },
      },
    }),
    () => "http://127.0.0.1:1234",
    (error) => errors.push(error),
    unexpected,
    root,
    unexpected,
    unexpected,
    unexpected,
    unexpected,
    (event) => {
      if (!("sessionId" in event)) throw new Error("Unexpected app-wide feedback");
      feedback.push(event);
      if (event.kind === "input")
        selectedAtInput.push(handler.conversation.snapshot().session?.sessionId);
    },
  );
  const post = (path: string, value: unknown) =>
    handler.app.request(`http://127.0.0.1:1234/api/conversation/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(value),
    });
  let reader: { cancel: () => Promise<void> } | undefined;
  const viewers: Pick<ReadableStreamDefaultReader<Uint8Array>, "read" | "cancel">[] = [];
  try {
    expect(await handler.conversation.open(owner)).toBe(true);
    expect((await post("open", { cwd, sessionFile: owner.getSessionFile() })).status).toBe(202);
    const stream = await handler.app.request("http://127.0.0.1:1234/api/events");
    const eventReader = stream.body!.getReader();
    reader = eventReader;
    const decoder = new TextDecoder();
    for (const controller of ["first", "second"]) {
      const response = await handler.app.request(
        `http://127.0.0.1:1234/api/events?controller=${controller}&session=${owner.getSessionId()}`,
      );
      viewers.push(response.body!.getReader());
    }
    async function waitForInput(viewer: (typeof viewers)[number], present: boolean) {
      while (true) {
        const chunk = await viewer.read();
        if (chunk.done) throw new Error("The frontend event stream ended.");
        const data = decoder
          .decode(chunk.value)
          .split("\n")
          .find((line) => line.startsWith("data: "));
        if (!data) continue;
        const event = JSON.parse(data.slice(6)) as { type?: string };
        if (event.type !== "conversation-state") continue;
        const state = validateConversationEvent(event);
        if (
          state.type !== "conversation-state" ||
          state.session?.sessionId !== owner.getSessionId()
        )
          continue;
        const question = state.session.questions?.[0];
        if (Boolean(question) === present) return question?.id;
      }
    }
    const pendingViews = Promise.all(viewers.map((viewer) => waitForInput(viewer, true)));
    expect((await post("prompt", { sessionId: owner.getSessionId(), text: "Ask" })).status).toBe(
      202,
    );
    expect(await handler.conversation.open(other)).toBe(true);
    expect((await post("open", { cwd, sessionFile: other.getSessionFile() })).status).toBe(202);
    let input;
    while (!input) {
      const chunk = await eventReader.read();
      if (chunk.done) throw new Error("Event stream ended before the question arrived.");
      const text = decoder.decode(chunk.value);
      if (!text.includes("event: conversation-state")) continue;
      const data = text.split("\n").find((line) => line.startsWith("data: "));
      if (!data) throw new Error("Missing conversation state.");
      const event = validateConversationEvent(JSON.parse(data.slice(6)));
      if (event.type !== "conversation-state") continue;
      const pending = event.background?.find(
        (session) => session.sessionId === owner.getSessionId(),
      )?.questions?.[0];
      if (pending) input = pending;
    }
    expect(input.form.requestedSchema.properties.reason?.title).toBe("Why?");
    expect(selectedAtInput).toEqual([other.getSessionId()]);
    expect(feedback.filter((event) => event.kind === "input")).toEqual([
      expect.objectContaining({
        sessionId: owner.getSessionId(),
        message: "Session Ask: Input requested.",
        speech: false,
        sound: true,
      }),
    ]);
    expect(await pendingViews).toEqual([input.id, input.id]);
    expect(
      await (
        await post("question-response", {
          sessionId: other.getSessionId(),
          id: input.id,
          submissionId: "wrong-session",
          response: { outcome: "cancelled" },
        })
      ).json(),
    ).toEqual({ status: "unknown" });
    const resolvedViews = Promise.all(viewers.map((viewer) => waitForInput(viewer, false)));
    const responses = await Promise.all(
      ["first", "second"].map(async (controller) =>
        handler.app.request("http://127.0.0.1:1234/api/conversation/question-response", {
          method: "POST",
          headers: { "content-type": "application/json", "x-goldfinch-controller": controller },
          body: JSON.stringify({
            sessionId: owner.getSessionId(),
            id: input.id,
            submissionId: controller,
            response: {
              outcome: "answered",
              answers: { reason: { kind: "value", value: `Answer from ${controller}` } },
            },
          }),
        }),
      ),
    );
    expect(responses.map((response) => response.status)).toEqual([200, 200]);
    const outcomes = await Promise.all(
      responses.map(async (response) =>
        validateQuestionFormSubmissionResult(await response.json()),
      ),
    );
    expect(outcomes.map((outcome) => outcome.status).sort((a, b) => a.localeCompare(b))).toEqual([
      "accepted",
      "settled",
    ]);
    await resolvedViews;
    while (true) {
      const chunk = await eventReader.read();
      if (chunk.done) throw new Error("Event stream ended before the answer completed.");
      const text = decoder.decode(chunk.value);
      if (!text.includes("event: conversation-state")) continue;
      const data = text.split("\n").find((line) => line.startsWith("data: "));
      if (!data) throw new Error("Missing conversation state.");
      const event = validateConversationEvent(JSON.parse(data.slice(6)));
      if (
        event.type === "conversation-state" &&
        event.background?.some(
          (session) =>
            session.sessionId === owner.getSessionId() &&
            session.responseOutcome?.status === "finished",
        )
      )
        break;
    }
    expect(owner.getBranch().at(-1)).toMatchObject({
      message: { role: "assistant", content: [{ type: "text", text: "Continuing." }] },
    });
    const winner = outcomes.findIndex((outcome) => outcome.status === "accepted");
    const branch = JSON.stringify(owner.getBranch());
    expect(branch).toContain(`Answer from ${["first", "second"][winner]}`);
    expect(branch).not.toContain(`Answer from ${["first", "second"][1 - winner]}`);
    expect(feedback.filter((event) => event.kind === "input")).toHaveLength(1);
    expect(errors).toEqual([]);
  } finally {
    await reader?.cancel();
    await Promise.all(viewers.map((viewer) => viewer.cancel()));
    try {
      await handler.close();
    } finally {
      start.mockRestore();
    }
  }
}, 15_000);
