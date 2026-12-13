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

it.each([
  ["rename", "Rename the current session"],
  ["delete", "Delete the current session"],
])(
  "reserves %s for the built-in command even if an extension registers it",
  async (name, description) => {
    const { cwd, agentDir, manager } = await fixture();
    new ProjectTrustStore(agentDir).set(cwd, true);
    await writeFile(
      join(cwd, ".pi", "extensions", `${name}.js`),
      `export default (pi) => pi.registerCommand("${name}", { handler: async () => {} });`,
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
          .commands.filter((command) => command.name === name),
      ).toEqual([{ name, source: "builtin", description }]);
      expect(() => conversation.prompt(manager.getSessionId(), `/${name} argument`)).toThrow(
        /not supported/i,
      );
    } finally {
      await conversation.close();
    }
  },
);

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

it("executes extension commands and expands hidden skills and prompt templates", async () => {
  const { cwd, agentDir, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  await mkdir(join(agentDir, "skills", "fixture"), { recursive: true });
  await mkdir(join(agentDir, "prompts"), { recursive: true });
  await writeFile(
    join(agentDir, "skills", "fixture", "SKILL.md"),
    "---\nname: fixture\ndescription: Fixture skill\n---\nSkill instructions",
  );
  await writeFile(join(agentDir, "prompts", "example.md"), "Template says $1");
  await writeFile(join(agentDir, "settings.json"), JSON.stringify({ enableSkillCommands: false }));
  await writeFile(
    join(cwd, ".pi", "extensions", "fixture.js"),
    `export default (pi) => {
      pi.registerCommand("fixture", {
        getArgumentCompletions: async (prefix) => {
          if (prefix === "error") throw new Error("Suggestions failed");
          if (prefix === "invalid") return undefined;
          if (prefix === "none") return null;
          return [{ value: prefix + "-value", label: "Fixture", description: "A suggestion" }];
        },
        handler: async (args) => { globalThis.__goldfinchCommand = args; }
      });
      pi.on("input", async (event) => event.text === "transform"
        ? { action: "transform", text: "/skill:fixture" }
        : { action: "continue" });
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
  try {
    expect(await conversation.open(manager)).toBe(true);
    if (!runtime?.model) throw new Error("Missing session model");
    const modelProvider = runtime.modelRuntime.getProvider(runtime.model.provider);
    if (!modelProvider?.streamSimple) throw new Error("Missing model provider");
    const { fauxProvider, fauxAssistantMessage } = await loadFaux();
    const provider = fauxProvider({ tokensPerSecond: 100, tokenSize: { min: 1, max: 1 } });
    provider.setResponses([
      fauxAssistantMessage("A streaming response long enough to execute a command."),
      fauxAssistantMessage("First"),
      fauxAssistantMessage("Second"),
      fauxAssistantMessage("Third"),
      fauxAssistantMessage("Fourth"),
      fauxAssistantMessage("Unexpected"),
    ]);
    const stream = spyOn(modelProvider, "streamSimple").mockImplementation(
      provider.provider.streamSimple,
    );
    try {
      expect(runtime.settingsManager.getEnableSkillCommands()).toBe(false);
      const routes = conversationRoutes(conversation, () => {});
      const response = await routes.request("/commands", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sessionId: manager.getSessionId() }),
      });
      expect(response.status).toBe(200);
      const catalog = validateSessionCommands(await response.json());
      expect(catalog.sessionId).toBe(manager.getSessionId());
      expect(catalog.commands.some((item) => item.name === "skill:fixture")).toBe(false);
      expect(catalog.commands).toContainEqual(
        expect.objectContaining({ name: "tree", source: "builtin" }),
      );
      expect(catalog.commands).toContainEqual(
        expect.objectContaining({ name: "model", source: "builtin" }),
      );
      expect(catalog.commands).toContainEqual(
        expect.objectContaining({ name: "thinking", source: "builtin" }),
      );
      for (const name of [
        "scoped-models",
        "settings",
        "hotkeys",
        "login",
        "logout",
        "debug",
        "new",
        "resume",
        "name",
        "quit",
        "copy",
        "session",
        "compact",
        "reload",
        "changelog",
        "trust",
        "export",
        "import",
        "fork",
        "clone",
        "clear",
        "hand-off",
      ]) {
        expect(catalog.commands).toContainEqual(
          expect.objectContaining({ name, source: "builtin" }),
        );
      }
      expect(catalog.commands.some((item) => item.name === "share")).toBe(false);
      expect(catalog.commands).toContainEqual(
        expect.objectContaining({ name: "fixture", source: "extension" }),
      );
      expect(catalog.commands).toContainEqual(
        expect.objectContaining({ name: "example", source: "prompt" }),
      );
      await writeFile(join(cwd, "completion.txt"), "file");
      const pathResponse = await routes.request("/paths", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sessionId: manager.getSessionId(), prefix: "comp" }),
      });
      expect(pathResponse.status).toBe(200);
      expect(await pathResponse.json()).toEqual({
        sessionId: manager.getSessionId(),
        items: [{ path: "completion.txt", directory: false }],
        warnings: [],
      });
      const failedPaths = await routes.request("/paths", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sessionId: manager.getSessionId(), prefix: "missing/file" }),
      });
      expect(failedPaths.status).toBe(409);
      const argumentsResponse = await routes.request("/commands/arguments", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          sessionId: manager.getSessionId(),
          command: "fixture",
          prefix: "abc",
        }),
      });
      expect(argumentsResponse.status).toBe(200);
      expect(await argumentsResponse.json()).toEqual({
        sessionId: manager.getSessionId(),
        items: [{ value: "abc-value", label: "Fixture", description: "A suggestion" }],
      });
      const failedArguments = await routes.request("/commands/arguments", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          sessionId: manager.getSessionId(),
          command: "fixture",
          prefix: "error",
        }),
      });
      expect(failedArguments.status).toBe(409);
      expect(await failedArguments.text()).toContain("Suggestions failed");
      await rejects(
        conversation.commandArguments({
          sessionId: manager.getSessionId(),
          command: "fixture",
          prefix: "invalid",
        }),
        /invalid argument suggestions/i,
      );
      expect(
        await conversation.commandArguments({
          sessionId: manager.getSessionId(),
          command: "fixture",
          prefix: "none",
        }),
      ).toEqual({ sessionId: manager.getSessionId(), items: [] });
      await rejects(
        conversation.commandArguments({
          sessionId: "other-session",
          command: "fixture",
          prefix: "",
        }),
        /no longer selected/i,
      );
      runtime.settingsManager.setEnableSkillCommands(true);
      expect(conversation.commands(manager.getSessionId()).commands).toContainEqual(
        expect.objectContaining({ name: "skill:fixture", source: "skill" }),
      );
      expect(() => conversation.commands("other-session")).toThrow(/no longer selected/i);
      runtime.settingsManager.setEnableSkillCommands(false);
      await conversation.prompt(manager.getSessionId(), " /fixture argument ");
      expect(Reflect.get(globalThis, "__goldfinchCommand")).toBe("argument");
      const running = conversation.prompt(manager.getSessionId(), "start response");
      const deadline = Date.now() + 5000;
      while (!runtime.isStreaming) {
        if (Date.now() > deadline) throw new Error("Streaming did not start");
        await Bun.sleep(5);
      }
      await rejects(conversation.compact(manager.getSessionId()), /settle before compacting/i);
      await rejects(conversation.reload(manager.getSessionId()), /activity to finish/i);
      expect(runtime.isStreaming).toBe(true);
      await conversation.prompt(manager.getSessionId(), "/fixture while-streaming");
      expect(Reflect.get(globalThis, "__goldfinchCommand")).toBe("while-streaming");
      await running;
      await conversation.prompt(manager.getSessionId(), "/skill:fixture details");
      await conversation.prompt(manager.getSessionId(), "/example answer");
      await conversation.prompt(manager.getSessionId(), "/example\nline");
      await conversation.prompt(manager.getSessionId(), "/example\tword");
      const userMessages = manager
        .getEntries()
        .filter((entry) => entry.type === "message" && entry.message.role === "user");
      expect(JSON.stringify(userMessages)).toContain("Skill instructions");
      expect(JSON.stringify(userMessages)).toContain("Template says answer");
      expect(JSON.stringify(userMessages)).toContain("Template says line");
      expect(JSON.stringify(userMessages)).toContain("Template says word");
      expect(provider.state.callCount).toBe(5);
      await unlink(join(agentDir, "skills", "fixture", "SKILL.md"));
      let accepted = false;
      await rejects(
        conversation.prompt(manager.getSessionId(), "/skill:fixture", () => (accepted = true)),
        /skill/i,
      );
      expect(accepted).toBe(false);
      expect(provider.state.callCount).toBe(5);
      await rejects(conversation.prompt(manager.getSessionId(), "transform"), /skill/i);
      expect(provider.state.callCount).toBe(5);
      await conversation.prompt(manager.getSessionId(), "ordinary message");
      expect(provider.state.callCount).toBe(6);
    } finally {
      stream.mockRestore();
    }
  } finally {
    await conversation.close();
    start.mockRestore();
    Reflect.deleteProperty(globalThis, "__goldfinchCommand");
  }
});
