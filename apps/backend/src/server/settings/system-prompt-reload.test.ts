import { afterEach, expect, it, spyOn } from "bun:test";
import { join } from "node:path";
import {
  type AgentSession,
  ProjectTrustStore,
  SessionManager,
} from "@earendil-works/pi-coding-agent";
import { validateSystemPromptResult } from "contracts";
import { createConversation } from "../../pi/conversation/conversation";
import * as piSession from "../../pi/sessions/session";
import { cleanupFixtures, fixture } from "../../pi/test-fixture";
import { systemPromptRoute } from "./system-prompt-route";

afterEach(cleanupFixtures);

it("applies saved prompts on reload using Pi's project precedence and active trust", async () => {
  const { agentDir, cwd, manager } = await fixture();
  const trust = new ProjectTrustStore(agentDir);
  trust.set(cwd, true);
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
  const next = createConversation(
    () => {},
    () => {},
  );
  const app = systemPromptRoute(conversation, () => agentDir);
  const request = (body: unknown) =>
    app.request("http://127.0.0.1/system-prompt", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const global = { scope: "global", file: "replacement" };
  const globalAppend = { scope: "global", file: "append" };
  const project = { scope: "project", file: "replacement", sessionId: manager.getSessionId() };
  const projectAppend = { ...project, file: "append" };
  async function save(selection: object, content: string) {
    const loaded = validateSystemPromptResult(
      await (await request({ ...selection, action: "load" })).json(),
    );
    const result = await request({
      ...selection,
      action: "save",
      revision: loaded.revision,
      content,
    });
    expect(result.status).toBe(200);
  }
  try {
    await save(global, "GLOBAL REPLACEMENT");
    await save(globalAppend, "GLOBAL APPEND");
    expect(await conversation.open(manager)).toBe(true);
    if (!runtime) throw new Error("Missing Pi runtime.");
    expect(runtime.systemPrompt).toContain("GLOBAL REPLACEMENT");
    expect(runtime.systemPrompt).toContain("GLOBAL APPEND");

    await save(project, "");
    await save(projectAppend, "PROJECT APPEND");
    expect(runtime.systemPrompt).toContain("GLOBAL REPLACEMENT");
    expect(runtime.systemPrompt).toContain("GLOBAL APPEND");
    await conversation.reload(manager.getSessionId());
    expect(runtime.resourceLoader.getSystemPrompt()).toBe("");
    expect(runtime.resourceLoader.getSystemPromptSource()?.path).toBe(
      join(cwd, ".pi", "SYSTEM.md"),
    );
    expect(runtime.systemPrompt).not.toContain("GLOBAL REPLACEMENT");
    expect(runtime.systemPrompt).not.toContain("GLOBAL APPEND");
    expect(runtime.systemPrompt).toContain("PROJECT APPEND");

    const current = validateSystemPromptResult(
      await (await request({ ...project, action: "load" })).json(),
    );
    expect(
      (await request({ ...project, action: "remove", revision: current.revision })).status,
    ).toBe(200);
    trust.set(cwd, false);
    await conversation.reload(manager.getSessionId());
    expect(runtime.systemPrompt).toContain("GLOBAL REPLACEMENT");
    expect(runtime.systemPrompt).toContain("PROJECT APPEND");
    expect(conversation.trust(manager.getSessionId()).activeTrusted).toBe(true);
    await conversation.close();
    expect(await next.open(SessionManager.inMemory(cwd))).toBe(true);
    if (!runtime) throw new Error("Missing Pi runtime.");
    expect(runtime.systemPrompt).toContain("GLOBAL REPLACEMENT");
    expect(runtime.systemPrompt).toContain("GLOBAL APPEND");
    expect(runtime.systemPrompt).not.toContain("PROJECT APPEND");
  } finally {
    await conversation.close();
    await next.close();
    start.mockRestore();
  }
});
