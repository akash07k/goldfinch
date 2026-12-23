import { afterEach, expect, it, spyOn } from "bun:test";
import { rejects } from "node:assert/strict";
import { mkdir, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type AgentSession,
  ProjectTrustStore,
  SessionManager,
} from "@earendil-works/pi-coding-agent";
import { conversationRoutes } from "../../../server/conversation/conversation-routes";
import { createConversation } from "../conversation";
import * as piSession from "../../sessions/session";
import { cleanupFixtures, fixture } from "../../test-fixture";

afterEach(cleanupFixtures);

it("identifies malformed skill files at startup and after reload", async () => {
  const { cwd, agentDir, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const skill = join(cwd, ".pi", "skills", "fixture", "SKILL.md");
  await mkdir(join(cwd, ".pi", "skills", "fixture"), { recursive: true });
  await writeFile(skill, "---\nname: fixture\n---\nNo description.");
  const conversation = createConversation(
    () => {},
    () => {},
  );
  try {
    expect(await conversation.open(manager)).toBe(true);
    const startup = conversation.snapshot().session?.diagnostics ?? [];
    expect(startup.some((entry) => entry.type === "warning" && entry.message.includes(skill))).toBe(
      true,
    );
    await conversation.reload(manager.getSessionId());
    const reloaded = conversation.snapshot().session?.diagnostics ?? [];
    expect(reloaded.filter((entry) => entry.message.includes(skill))).toEqual([
      expect.objectContaining({ type: "warning" }),
    ]);
  } finally {
    await conversation.close();
  }
});

it("reloads the selected session's Pi resources and reports extension load failures", async () => {
  const { cwd, agentDir, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  await writeFile(
    join(cwd, ".pi", "extensions", "fixture.js"),
    `export default (pi) => {
      pi.on("session_start", (event) => {
        globalThis.__reloadStarts = [...(globalThis.__reloadStarts ?? []), event.reason];
      });
      pi.on("session_shutdown", (event) => { globalThis.__reloadShutdown = event.reason; });
      pi.registerCommand("fixture", { handler: async () => { globalThis.__reloadCommand = true; } });
    };`,
  );
  const conversation = createConversation(
    () => {},
    () => {},
  );
  const routes = conversationRoutes(conversation, () => {});
  const request = (sessionId: string) =>
    routes.request("/reload", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId }),
    });
  try {
    expect(await conversation.open(manager)).toBe(true);
    expect((await request("")).status).toBe(400);
    expect((await request("other-session")).status).toBe(409);
    await mkdir(join(agentDir, "prompts"), { recursive: true });
    await writeFile(join(agentDir, "prompts", "new-prompt.md"), "New prompt");
    const response = await request(manager.getSessionId());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(Reflect.get(globalThis, "__reloadShutdown")).toBe("reload");
    expect(Reflect.get(globalThis, "__reloadStarts")).toContain("reload");
    expect(conversation.commands(manager.getSessionId()).commands).toContainEqual(
      expect.objectContaining({ name: "new-prompt", source: "prompt" }),
    );
    await conversation.prompt(manager.getSessionId(), "/fixture");
    expect(Reflect.get(globalThis, "__reloadCommand")).toBe(true);
    await writeFile(join(cwd, ".pi", "extensions", "broken.js"), "export default = ;");
    const failed = await request(manager.getSessionId());
    expect(failed.status).toBe(409);
    expect(await failed.text()).toContain("Resources may have changed");
    expect(conversation.snapshot().session?.diagnostics).toContainEqual(
      expect.objectContaining({ type: "error", message: expect.stringContaining("broken.js") }),
    );
    await unlink(join(cwd, ".pi", "extensions", "broken.js"));
    expect((await request(manager.getSessionId())).status).toBe(200);
    expect(
      conversation
        .snapshot()
        .session?.diagnostics.some(({ message }) => message.includes("broken.js")),
    ).toBe(false);
  } finally {
    await conversation.close();
    Reflect.deleteProperty(globalThis, "__reloadStarts");
    Reflect.deleteProperty(globalThis, "__reloadShutdown");
    Reflect.deleteProperty(globalThis, "__reloadCommand");
  }
});

it("blocks conflicting session work and waits for a pending reload before closing", async () => {
  const { cwd, agentDir, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  await writeFile(
    join(cwd, ".pi", "extensions", "fixture.js"),
    `export default (pi) => {
      pi.registerCommand("wait", { handler: async () => {
        globalThis.__commandStarted();
        await new Promise((resolve) => { globalThis.__finishCommand = resolve; });
      } });
      pi.on("session_start", async (event) => {
        if (event.reason !== "reload") return;
        globalThis.__reloadStarted();
        await new Promise((resolve) => { globalThis.__finishReload = resolve; });
      });
    };`,
  );
  let runtime: AgentSession | undefined;
  const original = piSession.startPiSession;
  const start = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
    const result = await original(options);
    runtime = result?.session;
    return result;
  });
  const conversation = createConversation(
    () => {},
    () => {},
  );
  let started!: () => void;
  const entered = new Promise<void>((resolve) => (started = resolve));
  Reflect.set(globalThis, "__reloadStarted", started);
  let commandStarted!: () => void;
  const commandEntered = new Promise<void>((resolve) => (commandStarted = resolve));
  Reflect.set(globalThis, "__commandStarted", commandStarted);
  let pending: Promise<void> | undefined;
  let closing: Promise<void> | undefined;
  try {
    expect(await conversation.open(manager)).toBe(true);
    if (!runtime) throw new Error("Missing session");
    const command = conversation.prompt(manager.getSessionId(), "/wait");
    await commandEntered;
    await rejects(conversation.reload(manager.getSessionId()), /activity to finish/i);
    const finishCommand: unknown = Reflect.get(globalThis, "__finishCommand");
    if (typeof finishCommand !== "function") throw new Error("Missing command resolver");
    finishCommand();
    await command;
    pending = conversation.reload(manager.getSessionId());
    await entered;
    await rejects(conversation.reload(manager.getSessionId()), /reload to finish/i);
    await rejects(conversation.catalog(manager.getSessionId()), /reload to finish/i);
    expect(() => conversation.prompt(manager.getSessionId(), "message")).toThrow(/busy/i);
    const refresh = spyOn(runtime.modelRuntime, "refresh");
    const canceled = new AbortController();
    const interrupted = conversation.refreshProviderModels("anthropic", canceled.signal);
    canceled.abort();
    await rejects(interrupted, /cannot refresh/i);
    const providerChange = conversation.refreshProviderModels("anthropic");
    await Bun.sleep(20);
    expect(refresh).not.toHaveBeenCalled();
    expect(conversation.prepareQuit()).toEqual([{ sessionId: manager.getSessionId(), cwd }]);
    conversation.cancelQuit();
    expect(await conversation.open(SessionManager.inMemory(cwd))).toBe(true);
    closing = conversation.close();
    expect(await Promise.race([closing.then(() => true), Bun.sleep(50).then(() => false)])).toBe(
      false,
    );
    const finish: unknown = Reflect.get(globalThis, "__finishReload");
    if (typeof finish !== "function") throw new Error("Missing reload resolver");
    finish();
    await pending;
    await providerChange;
    expect(refresh).toHaveBeenCalledTimes(1);
    await closing;
  } finally {
    const finishCommand: unknown = Reflect.get(globalThis, "__finishCommand");
    if (typeof finishCommand === "function") finishCommand();
    const finish: unknown = Reflect.get(globalThis, "__finishReload");
    if (typeof finish === "function") finish();
    await (closing ?? conversation.close());
    start.mockRestore();
    Reflect.deleteProperty(globalThis, "__commandStarted");
    Reflect.deleteProperty(globalThis, "__finishCommand");
    Reflect.deleteProperty(globalThis, "__reloadStarted");
    Reflect.deleteProperty(globalThis, "__finishReload");
  }
});
