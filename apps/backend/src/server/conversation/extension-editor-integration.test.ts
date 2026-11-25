import { afterEach, expect, it } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ProjectTrustStore, SessionManager } from "@earendil-works/pi-coding-agent";
import { createConversation } from "../../pi/conversation/conversation";
import { cleanupFixtures, fixture } from "../../pi/test-fixture";
import { conversationRoutes } from "./conversation-routes";

afterEach(cleanupFixtures);

it("retains startup and background extension editor actions for the owning session", async () => {
  const { cwd, agentDir, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  await writeFile(
    join(cwd, ".pi", "extensions", "fixture.js"),
    `export default (pi) => pi.on("session_start", (_event, ctx) => {
      ctx.ui.setEditorText("startup");
      (globalThis.goldfinchEditors ??= []).push((text) => ctx.ui.pasteToEditor(text));
    });`,
  );
  const conversation = createConversation(
    () => {},
    () => {},
  );
  const routes = conversationRoutes(conversation, () => {});
  const post = (path: string, value: unknown) =>
    routes.request(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(value),
    });

  try {
    expect(await conversation.open(manager)).toBe(true);
    const first = manager.getSessionId();
    const startup = conversation.snapshot().session?.editorActions?.[0];
    expect(startup).toMatchObject({ method: "replace", text: "startup", status: "pending" });
    const next = SessionManager.inMemory(cwd);
    expect(await conversation.open(next)).toBe(true);
    const callbacks = Reflect.get(globalThis, "goldfinchEditors") as Array<(text: string) => void>;
    callbacks[0]!("background");
    const background = conversation.snapshot().background?.find((item) => item.sessionId === first);
    expect(background?.editorActions).toMatchObject([
      { id: startup!.id, method: "replace", text: "startup" },
      { method: "paste", text: "background" },
    ]);
    expect(conversation.snapshot().session?.editorActions).toHaveLength(1);
    expect(
      (
        await post("/editor/claim", {
          sessionId: next.getSessionId(),
          id: startup!.id,
          review: true,
        })
      ).status,
    ).toBe(409);
    expect(
      (await post("/editor/claim", { sessionId: first, id: startup!.id, review: true })).status,
    ).toBe(200);
    expect(conversation.snapshot().background?.[0]?.editorActions?.[0]?.status).toBe("claimed");
    expect(
      await (
        await post("/editor/claim", { sessionId: first, id: startup!.id, review: true })
      ).json(),
    ).toEqual({ status: "uncertain" });
    expect((await post("/editor/acknowledge", { sessionId: first, id: startup!.id })).status).toBe(
      200,
    );
    expect(conversation.snapshot().background?.[0]?.editorActions).toMatchObject([
      { method: "paste", text: "background", status: "pending" },
    ]);
  } finally {
    try {
      await conversation.close();
    } finally {
      Reflect.deleteProperty(globalThis, "goldfinchEditors");
    }
  }
});

it("blocks late pending updates at Quit and rejects writes after final settlement", async () => {
  const { cwd, agentDir, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  await writeFile(
    join(cwd, ".pi", "extensions", "fixture.js"),
    `export default (pi) => {
      pi.on("session_start", (_event, ctx) => {
        globalThis.goldfinchEditor = (text) => ctx.ui.setEditorText(text);
      });
      pi.on("session_shutdown", (_event, ctx) => ctx.ui.setEditorText("shutdown"));
    };`,
  );
  const failures: Error[] = [];
  const conversation = createConversation(
    () => {},
    (error) => failures.push(error),
  );
  const routes = conversationRoutes(conversation, () => {});
  const quitToken = async () => {
    const response = await routes.request("/editor/quit-token");
    const body = (await response.json()) as { token: string };
    return body.token;
  };
  const finishQuit = (token: string) =>
    routes.request("/editor/finish-quit", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token }),
    });
  try {
    expect(await conversation.open(manager)).toBe(true);
    const write = Reflect.get(globalThis, "goldfinchEditor") as (text: string) => void;
    expect((await routes.request("/editor/quit-token")).status).toBe(409);
    conversation.prepareQuit();
    const oldToken = await quitToken();
    write("late");
    expect((await finishQuit(oldToken)).status).toBe(409);
    conversation.cancelQuit();
    const action = conversation.snapshot().session?.editorActions?.[0];
    expect(action).toMatchObject({ text: "late", status: "pending" });
    conversation.claimEditorAction(manager.getSessionId(), action!.id);
    conversation.acknowledgeEditorAction({ sessionId: manager.getSessionId(), id: action!.id });
    conversation.prepareQuit();
    expect((await finishQuit(oldToken)).status).toBe(409);
    expect((await finishQuit(await quitToken())).status).toBe(200);
    expect(() => write("too late")).toThrow(/during shutdown/i);
    conversation.cancelQuit();
    conversation.prepareQuit();
    const pendingToken = await quitToken();
    let release!: () => void;
    let started!: () => void;
    const reading = new Promise<void>((resolve) => (started = resolve));
    const proceed = new Promise<void>((resolve) => (release = resolve));
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        started();
        await proceed;
        controller.enqueue(new TextEncoder().encode(JSON.stringify({ token: pendingToken })));
        controller.close();
      },
    });
    const pendingFinish = routes.request("/editor/finish-quit", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    });
    await reading;
    conversation.cancelQuit();
    conversation.prepareQuit();
    release();
    expect((await pendingFinish).status).toBe(409);
    conversation.cancelQuit();
    write("resumed");
    expect(conversation.snapshot().session?.editorActions).toMatchObject([{ text: "resumed" }]);
    const resumed = conversation.snapshot().session?.editorActions?.[0];
    conversation.claimEditorAction(manager.getSessionId(), resumed!.id);
    conversation.acknowledgeEditorAction({ sessionId: manager.getSessionId(), id: resumed!.id });
    conversation.prepareQuit();
    expect((await finishQuit(await quitToken())).status).toBe(200);
    await conversation.close();
    expect(failures.map((error) => error.message)).toContain(
      "The owning session is shutting down.",
    );
    expect(conversation.snapshot().session?.editorActions).toBeUndefined();
  } finally {
    try {
      await conversation.close();
    } finally {
      Reflect.deleteProperty(globalThis, "goldfinchEditor");
    }
  }
});
