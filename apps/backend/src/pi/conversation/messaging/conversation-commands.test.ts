import { afterEach, expect, it, spyOn } from "bun:test";
import { rejects } from "node:assert/strict";
import { mkdir, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type AgentSession,
  ProjectTrustStore,
  SessionManager,
  VERSION,
} from "@earendil-works/pi-coding-agent";
import { validateChangelog, validateSessionCommands, validateSessionStats } from "contracts";
import { conversationRoutes } from "../../../server/conversation/conversation-routes";
import { createConversation } from "../conversation";
import * as piSession from "../../sessions/session";
import { cleanupFixtures, fixture, loadFaux } from "../../test-fixture";

afterEach(cleanupFixtures);

it("rejects unknown and unsupported slash commands before accepting a prompt", async () => {
  const { cwd, agentDir, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const conversation = createConversation(
    () => {},
    () => {},
  );
  try {
    expect(await conversation.open(manager)).toBe(true);
    const entries = manager.getEntries().length;
    let accepted = false;
    expect(() =>
      conversation.prompt(manager.getSessionId(), "/not-a-command", () => (accepted = true)),
    ).toThrow(/unknown.*not-a-command/i);
    expect(() =>
      conversation.prompt(manager.getSessionId(), "/login", () => (accepted = true)),
    ).toThrow(/login.*not supported/i);
    for (const command of ["/arminsayshi", "/dementedelves"]) {
      expect(() => conversation.prompt(manager.getSessionId(), command)).toThrow(/not supported/i);
    }
    for (const command of ["/model search", "/thinking high"]) {
      expect(() => conversation.prompt(manager.getSessionId(), command)).toThrow(
        /arguments.*not supported.*use/i,
      );
    }
    expect(accepted).toBe(false);
    expect(manager.getEntries()).toHaveLength(entries);
  } finally {
    await conversation.close();
  }
});

it("does not discover or execute commands from an untrusted project", async () => {
  const { cwd, agentDir, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, false);
  await writeFile(
    join(cwd, ".pi", "extensions", "fixture.js"),
    `export default (pi) => pi.registerCommand("project-command", { handler: async () => {} });`,
  );
  const conversation = createConversation(
    () => {},
    () => {},
  );
  try {
    expect(await conversation.open(manager)).toBe(true);
    expect(
      conversation
        .commands(manager.getSessionId())
        .commands.some((command) => command.name === "project-command"),
    ).toBe(false);
    expect(() => conversation.prompt(manager.getSessionId(), "/project-command")).toThrow(
      /unknown.*project-command/i,
    );
  } finally {
    await conversation.close();
  }
});

it("returns Pi's last assistant response for the requested retained session", async () => {
  const { agentDir, cwd, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const conversation = createConversation(
    () => {},
    () => {},
  );
  const routes = conversationRoutes(conversation, () => {});
  const request = (sessionId: string) =>
    routes.request("/assistant-text", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId }),
    });
  try {
    expect(await conversation.open(manager)).toBe(true);
    expect((await request(manager.getSessionId())).status).toBe(409);
    await rejects(conversation.compact(manager.getSessionId()), /nothing to compact/i);
    const invalid = await routes.request("/compact", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId: manager.getSessionId(), instructions: "", extra: true }),
    });
    expect(invalid.status).toBe(400);
    const unavailable = await routes.request("/compact", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId: "other-session" }),
    });
    expect(unavailable.status).toBe(409);
    const { fauxAssistantMessage } = await loadFaux();
    await conversation.close();
    manager.appendMessage({ role: "user", content: "Question", timestamp: Date.now() });
    manager.appendMessage(fauxAssistantMessage(" Assistant reply "));
    manager.appendMessage({ role: "user", content: "A later question", timestamp: Date.now() });
    const reopened = createConversation(
      () => {},
      () => {},
    );
    try {
      expect(await reopened.open(manager)).toBe(true);
      const selectedRoutes = conversationRoutes(reopened, () => {});
      const response = await selectedRoutes.request("/assistant-text", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sessionId: manager.getSessionId() }),
      });
      expect(await response.json()).toEqual({
        sessionId: manager.getSessionId(),
        text: "Assistant reply",
      });
      const stats = await selectedRoutes.request("/stats", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sessionId: manager.getSessionId() }),
      });
      expect(stats.status).toBe(200);
      expect(validateSessionStats(await stats.json())).toMatchObject({
        sessionId: manager.getSessionId(),
        userMessages: 2,
        assistantMessages: 1,
        totalMessages: 3,
        cacheWarming: { mode: "idle" },
        cacheRebilling: { missCount: 0 },
      });
      const other = SessionManager.inMemory(cwd);
      expect(await reopened.open(other)).toBe(true);
      const retainedResponse = await selectedRoutes.request("/assistant-text", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sessionId: manager.getSessionId() }),
      });
      expect(retainedResponse.status).toBe(200);
      expect(await retainedResponse.json()).toEqual({
        sessionId: manager.getSessionId(),
        text: "Assistant reply",
      });
      expect(reopened.snapshot().session?.sessionId).toBe(other.getSessionId());
      expect(() => reopened.sessionStats("other-session")).toThrow(/no longer selected/i);
      expect(() => reopened.assistantText("other-session")).toThrow(/no longer selected/i);
    } finally {
      await reopened.close();
    }
  } finally {
    await conversation.close();
  }
});

it("loads bundled Pi release notes only for the selected session and reports missing notes", async () => {
  const { root, cwd, agentDir, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const conversation = createConversation(
    () => {},
    () => {},
  );
  const routes = conversationRoutes(conversation, () => {});
  const request = (sessionId: string) =>
    routes.request("/changelog", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId }),
    });
  try {
    expect(await conversation.open(manager)).toBe(true);
    expect((await request("other-session")).status).toBe(409);
    expect((await request("")).status).toBe(400);
    const response = await request(manager.getSessionId());
    expect(response.status).toBe(200);
    const notes = validateChangelog(await response.json());
    expect(notes.sessionId).toBe(manager.getSessionId());
    expect(notes.text).toContain(`## [${VERSION}]`);
    process.env.PI_PACKAGE_DIR = root;
    const missing = await request(manager.getSessionId());
    expect(missing.status).toBe(409);
    expect(await missing.json()).toMatchObject({ error: { code: "changelog-failed" } });
  } finally {
    delete process.env.PI_PACKAGE_DIR;
    await conversation.close();
  }
});

it("does not accept an extension command when its requested interaction is unavailable", async () => {
  const { cwd, agentDir, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  await writeFile(
    join(cwd, ".pi", "extensions", "fixture.js"),
    `export default (pi) => pi.registerCommand("interact", {
      handler: async (_args, ctx) => { await ctx.ui.custom(() => {}); }
    });`,
  );
  const conversation = createConversation(
    () => {},
    () => {},
  );
  try {
    expect(await conversation.open(manager)).toBe(true);
    let accepted = false;
    await rejects(
      conversation.prompt(manager.getSessionId(), "/interact", () => (accepted = true)),
      /custom.*not supported/i,
    );
    expect(accepted).toBe(false);
    const response = await conversationRoutes(conversation, () => {}).request("/prompt", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId: manager.getSessionId(), text: "/interact" }),
    });
    expect(response.status).toBe(409);
    expect(await response.text()).toContain("check before retrying");
  } finally {
    await conversation.close();
  }
});

it("returns delayed argument suggestions for their retained originating session", async () => {
  const { cwd, agentDir, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  await writeFile(
    join(cwd, ".pi", "extensions", "fixture.js"),
    `export default (pi) => pi.registerCommand("slow", {
      getArgumentCompletions: () => new Promise((resolve) => { globalThis.__finishSuggestions = resolve; }),
      handler: async () => {}
    });`,
  );
  const conversation = createConversation(
    () => {},
    () => {},
  );
  try {
    expect(await conversation.open(manager)).toBe(true);
    const pending = conversation.commandArguments({
      sessionId: manager.getSessionId(),
      command: "slow",
      prefix: "",
    });
    const finish = Reflect.get(globalThis, "__finishSuggestions");
    if (typeof finish !== "function") throw new Error("Missing completion resolver");
    expect(await conversation.open(SessionManager.inMemory(cwd))).toBe(true);
    finish([{ value: "old", label: "Old" }]);
    expect(await pending).toEqual({
      sessionId: manager.getSessionId(),
      items: [{ value: "old", label: "Old" }],
    });
  } finally {
    await conversation.close();
    Reflect.deleteProperty(globalThis, "__finishSuggestions");
  }
});

it.each([false, true])(
  "waits for an in-flight extension completion before disposal (failure: %s)",
  async (failCompletion) => {
    const { cwd, agentDir, manager } = await fixture();
    new ProjectTrustStore(agentDir).set(cwd, true);
    await writeFile(
      join(cwd, ".pi", "extensions", "fixture.js"),
      `export default (pi) => pi.registerCommand("slow", {
      getArgumentCompletions: () => new Promise((resolve, reject) => {
        globalThis.__finishSuggestions = (fail) => fail ? reject(new Error("Fixture completion failed")) : resolve([]);
      }),
      handler: async () => {}
    });`,
    );
    let session: AgentSession | undefined;
    const original = piSession.startPiSession;
    const start = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
      const result = await original(options);
      session = result?.session;
      return result;
    });
    const conversation = createConversation(
      () => {},
      () => {},
    );
    let finish: (() => void) | undefined;
    let closing: Promise<void> | undefined;
    try {
      expect(await conversation.open(manager)).toBe(true);
      if (!session) throw new Error("Missing session");
      const dispose = spyOn(session, "dispose");
      const suggestions = conversation
        .commandArguments({ sessionId: manager.getSessionId(), command: "slow", prefix: "" })
        .then(
          () => undefined,
          (error: unknown) => error,
        );
      const resolver: unknown = Reflect.get(globalThis, "__finishSuggestions");
      if (typeof resolver !== "function") throw new Error("Missing completion resolver");
      finish = () => resolver(failCompletion);
      expect(conversation.prepareQuit()).toEqual([{ sessionId: manager.getSessionId(), cwd }]);
      conversation.cancelQuit();
      closing = conversation.close();
      const completed = await Promise.race([
        closing.then(() => true),
        Bun.sleep(50).then(() => false),
      ]);
      expect(completed).toBe(false);
      expect(dispose).not.toHaveBeenCalled();
      finish();
      expect(await suggestions).toMatchObject({
        message: failCompletion ? "Fixture completion failed" : expect.stringMatching(/quit/i),
      });
      await closing;
      expect(dispose).toHaveBeenCalledTimes(1);
    } finally {
      finish?.();
      try {
        await (closing ?? conversation.close());
      } finally {
        start.mockRestore();
        Reflect.deleteProperty(globalThis, "__finishSuggestions");
      }
    }
  },
);

