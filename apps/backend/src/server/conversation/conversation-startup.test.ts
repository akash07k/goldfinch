import { afterEach, expect, it, spyOn } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type AgentSession, ProjectTrustStore } from "@earendil-works/pi-coding-agent";
import { defaultSettings, validateConversationEvent } from "contracts";
import * as piSession from "../../pi/sessions/session";
import { cleanupFixtures, fixture } from "../../pi/test-fixture";
import { createFoundationHandler } from "../foundation";

afterEach(cleanupFixtures);

it("streams startup extension work before binding finishes and restores its identity on reconnect", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  let noticeDone!: () => void;
  const notice = new Promise<void>((resolve) => {
    noticeDone = resolve;
  });
  Reflect.set(globalThis, "goldfinchStartupNoticeDone", noticeDone);
  await writeFile(
    join(cwd, ".pi", "extensions", "fixture.js"),
    `export default (pi) => pi.on("session_start", async (_event, ctx) => {
       pi.sendUserMessage("Startup message");
       await ctx.ui.input("Hold startup");
       ctx.ui.notify("Error while disconnected", "error");
       globalThis.goldfinchStartupNoticeDone();
     });`,
  );
  type Assistant = Extract<
    NonNullable<AgentSession["state"]["streamingMessage"]>,
    { role: "assistant" }
  >;
  const {
    fauxProvider,
    fauxAssistantMessage,
  }: {
    fauxProvider: () => {
      provider: { streamSimple: AgentSession["agent"]["streamFunction"] };
      setResponses: (responses: Assistant[]) => void;
    };
    fauxAssistantMessage: (text: string) => Assistant;
  } = await import(
    import.meta.resolve(
      "@earendil-works/pi-ai",
      fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent")),
    )
  );
  const provider = fauxProvider();
  provider.setResponses([fauxAssistantMessage("Startup answer")]);
  const start = piSession.startPiSession;
  const spy = spyOn(piSession, "startPiSession").mockImplementation((options) =>
    start({
      ...options,
      bindings: (session) => {
        session.agent.streamFunction = provider.provider.streamSimple;
        return typeof options.bindings === "function"
          ? options.bindings(session)
          : options.bindings;
      },
    }),
  );
  const errors: Error[] = [];
  const handler = createFoundationHandler(
    () => ({ type: "foundation-state", appVersion: "0.1.0", settings: defaultSettings }),
    () => "http://127.0.0.1:1234",
    (error) => errors.push(error),
    async () => {
      throw new Error("Unexpected settings action");
    },
    root,
    async () => {
      throw new Error("Unexpected settings action");
    },
    async () => {
      throw new Error("Unexpected session roots action");
    },
    async () => {
      throw new Error("Unexpected navigation action");
    },
    async () => {
      throw new Error("Unexpected accessibility action");
    },
  );
  const decoder = new TextDecoder();
  async function next(reader: Pick<ReadableStreamDefaultReader<Uint8Array>, "read">) {
    while (true) {
      const result = await reader.read();
      if (result.done) throw new Error("The event stream ended");
      const event = decoder.decode(result.value);
      if (event.startsWith("event: notification-")) continue;
      const data = event.split("\n").find((line) => line.startsWith("data: "));
      if (!data) throw new Error("Missing SSE data");
      return JSON.parse(data.slice(6)) as unknown;
    }
  }
  const post = (path: string, value: unknown) =>
    handler.app.request(`http://127.0.0.1:1234/api/conversation/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(value),
    });
  try {
    const reader = (
      await handler.app.request("http://127.0.0.1:1234/api/events")
    ).body!.getReader();
    await next(reader);
    await next(reader);
    expect((await post("open", { cwd })).status).toBe(202);
    const ids: string[] = [];
    while (true) {
      const event = validateConversationEvent(await next(reader));
      if (event.type !== "conversation-event") continue;
      if (event.event.type === "message_start" && event.messageId) ids.push(event.messageId);
      if (event.event.type === "agent_settled") break;
    }
    expect(ids.length).toBeGreaterThanOrEqual(2);
    await reader.cancel();
    const reconnect = (
      await handler.app.request("http://127.0.0.1:1234/api/events")
    ).body!.getReader();
    await next(reconnect);
    const state = validateConversationEvent(await next(reconnect));
    if (state.type !== "conversation-state" || !state.session) throw new Error("Missing session");
    expect(state.session.status).toBe("starting");
    expect(ids.every((id) => state.session?.entries.some((entry) => entry.id === id))).toBe(true);
    expect(JSON.stringify(state.session.entries)).toContain("Startup answer");
    const input = state.session.inputs[0];
    if (!input) throw new Error("Missing startup input");
    await reconnect.cancel();
    expect(
      (await post("input", { sessionId: input.sessionId, id: input.id, value: "continue" })).status,
    ).toBe(200);
    await notice;
    const restored = (
      await handler.app.request("http://127.0.0.1:1234/api/events")
    ).body!.getReader();
    await next(restored);
    const recovered = validateConversationEvent(await next(restored));
    if (recovered.type !== "conversation-state" || !recovered.session)
      throw new Error("Missing recovered session");
    expect(recovered.session.diagnostics).toContainEqual({
      type: "error",
      message: "Error while disconnected",
    });
    await restored.cancel();
    expect(errors).toEqual([]);
  } finally {
    try {
      await handler.close();
    } finally {
      spy.mockRestore();
      Reflect.deleteProperty(globalThis, "goldfinchStartupNoticeDone");
    }
  }
});
