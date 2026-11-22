import { afterEach, expect, it, spyOn } from "bun:test";
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  ProjectTrustStore,
  SessionManager,
  type AgentSession,
} from "@earendil-works/pi-coding-agent";
import { validateEffectiveSystemPrompt } from "contracts";
import { createConversation } from "../../pi/conversation/conversation";
import * as piSession from "../../pi/sessions/session";
import { cleanupFixtures, fixture } from "../../pi/test-fixture";
import { systemPromptRoute } from "./system-prompt-route";

afterEach(cleanupFixtures);

it("returns only the selected ready session's current prompt without modifying files", async () => {
  const { agentDir, cwd, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const context = "Synthetic private context for the fixture.";
  await writeFile(join(cwd, "AGENTS.md"), context);
  let runtime: AgentSession | undefined;
  const original = piSession.startPiSession;
  const start = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
    const result = await original(options);
    runtime = result?.session;
    return result;
  });

  const events: unknown[] = [];
  const conversation = createConversation(
    (event) => events.push(event),
    () => {},
  );
  const app = systemPromptRoute(conversation, () => agentDir);
  const request = (sessionId: string) =>
    app.request("http://127.0.0.1/effective-system-prompt", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId }),
    });
  try {
    expect((await request(manager.getSessionId())).status).toBe(409);
    expect(await conversation.open(manager)).toBe(true);
    if (!runtime) throw new Error("Missing Pi runtime");
    const response = await request(manager.getSessionId());
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const snapshot = validateEffectiveSystemPrompt(await response.json());
    expect(snapshot).toMatchObject({
      sessionId: manager.getSessionId(),
      text: runtime.systemPrompt,
    });
    expect(snapshot.text).toContain(context);
    expect(typeof snapshot.readAt).toBe("number");
    expect(existsSync(join(agentDir, "SYSTEM.md"))).toBe(false);
    expect(JSON.stringify(events)).not.toContain(context);
    expect((await request("other-session")).status).toBe(409);
    expect(await conversation.open(SessionManager.inMemory(cwd))).toBe(true);
    expect((await request(manager.getSessionId())).status).toBe(409);
    const activeId = conversation.snapshot().session?.sessionId;
    if (!activeId) throw new Error("Missing active session");
    const failed = spyOn(conversation, "effectiveSystemPrompt").mockImplementation(() => {
      throw new Error(context);
    });
    const failure = await request(activeId);
    expect(failure.status).toBe(500);
    expect(await failure.text()).not.toContain(context);
    failed.mockRestore();
  } finally {
    await conversation.close();
    start.mockRestore();
  }
});

it("does not include an untrusted project's replacement prompt", async () => {
  const { agentDir, cwd, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, false);
  const privatePrompt = "Untrusted replacement must not load.";
  await writeFile(join(cwd, ".pi", "SYSTEM.md"), privatePrompt);
  const conversation = createConversation(
    () => {},
    () => {},
  );
  const app = systemPromptRoute(conversation, () => agentDir);
  try {
    expect(await conversation.open(manager)).toBe(true);
    const response = await app.request("http://127.0.0.1/effective-system-prompt", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId: manager.getSessionId() }),
    });
    expect(response.status).toBe(200);
    const snapshot = validateEffectiveSystemPrompt(await response.json());
    expect(snapshot.text).not.toContain(privatePrompt);
  } finally {
    await conversation.close();
  }
});
