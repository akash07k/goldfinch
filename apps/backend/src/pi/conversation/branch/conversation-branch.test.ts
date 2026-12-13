import { afterEach, expect, it, spyOn } from "bun:test";
import { rejects } from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import * as Pi from "@earendil-works/pi-coding-agent";
import { ProjectTrustStore, SessionManager } from "@earendil-works/pi-coding-agent";
import { createConversation } from "../conversation";
import { configuredSessionDirectory, createSessionManager } from "../../sessions/manager";
import * as piSession from "../../sessions/session";
import { cleanupFixtures, fixture, loadFaux } from "../../test-fixture";

afterEach(cleanupFixtures);
const prepare = async () => {};

it("names a cleared session without changing the source", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const source = SessionManager.create(cwd, join(root, "sessions"));
  source.appendMessage({ role: "user", content: "Original", timestamp: 1 });
  const conversation = createConversation(
    () => {},
    () => {},
  );
  try {
    expect(await conversation.open(source)).toBe(true);
    const result = await conversation.startBranch(
      { sessionId: source.getSessionId(), kind: "clear", name: "A new conversation" },
      prepare,
    );
    if (result.status !== "created") throw new Error("Clear was unexpectedly canceled");
    const destination = conversation.retainedManager(cwd, result.sessionFile);
    expect(destination?.getSessionName()).toBe("A new conversation");
    expect(source.getSessionName()).toBeUndefined();
    expect(destination?.getSessionId()).not.toBe(source.getSessionId());
    expect(destination?.getBranch().some((entry) => entry.type === "message")).toBe(false);
  } finally {
    await conversation.close();
  }
});

it("keeps queued work and can reopen an unsaved source after it becomes idle", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const source = SessionManager.create(cwd, join(root, "sessions"));
  const original = piSession.startPiSession;
  let session: Pi.AgentSession | undefined;
  const start = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
    const result = await original(options);
    if (options.sessionManager === source) session = result?.session;
    return result;
  });
  const conversation = createConversation(
    () => {},
    () => {},
  );
  try {
    expect(await conversation.open(source)).toBe(true);
    const result = await conversation.startBranch(
      { sessionId: source.getSessionId(), kind: "clear" },
      prepare,
    );
    if (result.status !== "created") throw new Error("Clear was unexpectedly canceled");
    const destination = conversation.retainedManager(cwd, result.sessionFile);
    if (!destination || !session) throw new Error("Missing session");
    expect(await conversation.open(destination)).toBe(true);
    await session.followUp("Queued while opening");
    await rejects(
      conversation.releaseClearedSession(source.getSessionId(), result.sessionId),
      /active or queued work/i,
    );
    expect(conversation.snapshot(source.getSessionId()).session?.queues?.followUp).toEqual([
      "Queued while opening",
    ]);
    session.clearQueue();
    await conversation.releaseClearedSession(source.getSessionId(), result.sessionId);
    expect(conversation.snapshot(source.getSessionId()).session?.status).toBe("closed");
    expect(await Bun.file(source.getSessionFile()!).exists()).toBe(false);
    expect(conversation.renameRetained(cwd, source.getSessionFile()!, "Saved name")).toBe(true);
    expect(await conversation.open(source)).toBe(true);
    expect(conversation.snapshot().session?.sessionId).toBe(source.getSessionId());
    expect(conversation.snapshot().session?.name).toBe("Saved name");
  } finally {
    await conversation.close();
    start.mockRestore();
  }
});

it("keeps a source open if it starts work after the clear destination is ready", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const source = SessionManager.create(cwd, join(root, "sessions"));
  const { fauxProvider, fauxAssistantMessage } = await loadFaux();
  const provider = fauxProvider({ tokensPerSecond: 5, tokenSize: { min: 1, max: 1 } });
  provider.setResponses([fauxAssistantMessage("A response that is still in progress")]);
  const original = piSession.startPiSession;
  const start = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
    const result = await original(options);
    if (result) result.session.agent.streamFunction = provider.provider.streamSimple;
    return result;
  });
  const streaming = Promise.withResolvers<void>();
  const conversation = createConversation(
    (event) => {
      if (event.type === "conversation-event" && event.event.type === "message_update")
        streaming.resolve();
    },
    () => {},
  );
  try {
    expect(await conversation.open(source)).toBe(true);
    const result = await conversation.startBranch(
      { sessionId: source.getSessionId(), kind: "clear" },
      prepare,
    );
    if (result.status !== "created") throw new Error("Clear was unexpectedly canceled");
    const destination = conversation.retainedManager(cwd, result.sessionFile);
    if (!destination) throw new Error("Missing session");
    expect(await conversation.open(destination)).toBe(true);
    const prompt = conversation.prompt(source.getSessionId(), "New work");
    await streaming.promise;
    await rejects(
      conversation.releaseClearedSession(source.getSessionId(), result.sessionId),
      /active or queued work/i,
    );
    expect(conversation.snapshot(source.getSessionId()).session?.status).toBe("ready");
    await Promise.all([conversation.stop(source.getSessionId()), prompt]);
  } finally {
    await conversation.close();
    start.mockRestore();
  }
});

it("forks a retained source without changing the current conversation", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const source = SessionManager.create(cwd, join(root, "sessions"));
  source.appendMessage({ role: "user", content: "First", timestamp: 1 });
  const target = source.appendMessage({ role: "user", content: "Restore me", timestamp: 2 });
  const other = SessionManager.create(cwd, join(root, "sessions"));
  const conversation = createConversation(
    () => {},
    () => {},
  );
  try {
    expect(await conversation.open(source)).toBe(true);
    const leaf = source.getLeafId();
    expect(await conversation.open(other)).toBe(true);
    let restored: string | undefined;
    const result = await conversation.startBranch(
      { sessionId: source.getSessionId(), kind: "fork", targetId: target, expectedLeafId: leaf },
      async (_manager, text) => {
        restored = text;
      },
    );
    expect(result.status).toBe("created");
    expect(restored).toBe("Restore me");
    expect(source.getLeafId()).toBe(leaf);
    expect(conversation.snapshot().session?.sessionId).toBe(other.getSessionId());
    expect(JSON.stringify(other.getBranch())).not.toContain("Restore me");
  } finally {
    await conversation.close();
  }
});

it.each([["default"], ["custom"]] as const)(
  "uses the %s directory when branching a session opened from elsewhere",
  async (directoryKind) => {
    const { root, cwd, agentDir } = await fixture();
    new ProjectTrustStore(agentDir).set(cwd, true);
    const previous = SessionManager.create(cwd, join(root, "previous"));
    const first = previous.appendMessage({ role: "user", content: "First", timestamp: 1 });
    previous.appendMessage({ role: "user", content: "Second", timestamp: 2 });
    const oldFile = previous.getSessionFile()!;
    const configured = directoryKind === "custom" ? join(root, "configured") : undefined;
    if (configured)
      await writeFile(
        join(cwd, ".pi", "settings.json"),
        JSON.stringify({ sessionDir: configured }),
      );
    const source = createSessionManager(Pi, cwd, oldFile, configuredSessionDirectory(cwd));
    const expected = configured ?? SessionManager.create(cwd).getSessionDir();
    expect(source.getSessionFile()).toBe(oldFile);
    expect(source.getCustomSessionDir()).toBe(configured);
    const conversation = createConversation(
      () => {},
      () => {},
    );
    try {
      expect(await conversation.open(source)).toBe(true);
      const before = await Bun.file(oldFile).text();
      for (const kind of ["clear", "fork", "clone"] as const) {
        const request =
          kind === "fork"
            ? {
                sessionId: source.getSessionId(),
                kind,
                targetId: first,
                expectedLeafId: source.getLeafId(),
              }
            : { sessionId: source.getSessionId(), kind };
        const result = await conversation.startBranch(request, prepare);
        if (result.status !== "created") throw new Error(`${kind} was unexpectedly canceled`);
        expect(dirname(result.sessionFile)).toBe(expected);
      }
      expect(await Bun.file(oldFile).text()).toBe(before);
    } finally {
      await conversation.close();
    }
  },
);

it("honors Pi hooks and preserves the source during fork, clone, and clear", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const events: Array<{ type: string; reason?: string; position?: string }> = [];
  const control = { events, veto: false };
  Reflect.set(globalThis, "__goldfinchBranchTest", control);
  await writeFile(
    join(cwd, ".pi", "extensions", "branch.js"),
    `export default (pi) => {
      for (const type of ["session_before_fork", "session_before_switch", "session_start", "session_shutdown"]) {
        pi.on(type, (event) => {
          globalThis.__goldfinchBranchTest.events.push(event);
          if (type.startsWith("session_before_") && globalThis.__goldfinchBranchTest.veto)
            return { cancel: true };
        });
      }
    };`,
  );
  const source = SessionManager.create(cwd, join(root, "sessions"));
  const first = source.appendMessage({ role: "user", content: "First", timestamp: 1 });
  const second = source.appendMessage({ role: "user", content: "Second", timestamp: 2 });
  const conversation = createConversation(
    () => {},
    () => {},
  );
  try {
    expect(await conversation.open(source)).toBe(true);
    const leaf = source.getLeafId();
    control.veto = true;
    expect(
      await conversation.startBranch(
        {
          sessionId: source.getSessionId(),
          kind: "fork",
          targetId: second,
          expectedLeafId: leaf,
        },
        prepare,
      ),
    ).toEqual({ status: "cancelled" });
    expect(
      await conversation.startBranch({ sessionId: source.getSessionId(), kind: "clear" }, prepare),
    ).toEqual({ status: "cancelled" });
    expect(source.getLeafId()).toBe(leaf);
    control.veto = false;
    const fork = await conversation.startBranch(
      { sessionId: source.getSessionId(), kind: "fork", targetId: second, expectedLeafId: leaf },
      prepare,
    );
    if (fork.status !== "created") throw new Error("Fork was unexpectedly canceled");
    expect(fork.selectedText).toBe("Second");
    const forkEntries = SessionManager.open(
      fork.sessionFile,
      source.getSessionDir(),
      cwd,
    ).getBranch();
    expect(forkEntries.some((entry) => entry.id === first)).toBe(true);
    expect(forkEntries.some((entry) => entry.id === second)).toBe(false);
    const clone = await conversation.startBranch(
      { sessionId: source.getSessionId(), kind: "clone" },
      prepare,
    );
    if (clone.status !== "created") throw new Error("Clone was unexpectedly canceled");
    expect(SessionManager.open(clone.sessionFile, source.getSessionDir(), cwd).getBranch()).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: second })]),
    );
    const clear = await conversation.startBranch(
      { sessionId: source.getSessionId(), kind: "clear" },
      prepare,
    );
    if (clear.status !== "created") throw new Error("Clear was unexpectedly canceled");
    expect(conversation.snapshot().session?.sessionId).toBe(source.getSessionId());
    const sourceSelection = conversation.snapshot().session;
    expect(clear.sessionId).not.toBe(source.getSessionId());
    const destination = conversation.retainedManager(cwd, clear.sessionFile);
    if (!destination) throw new Error("Missing cleared session");
    expect(await conversation.open(destination)).toBe(true);
    expect(conversation.snapshot().session?.model).toEqual(sourceSelection?.model);
    expect(conversation.snapshot().session?.thinkingLevel).toBe(sourceSelection?.thinkingLevel);
    expect(destination.getBranch().some((entry) => entry.type === "message")).toBe(false);
    expect(await conversation.open(source)).toBe(true);
    expect(source.getBranch()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: first }),
        expect.objectContaining({ id: second }),
      ]),
    );
    expect(source.getLeafId()).toBe(leaf);
    expect(events.filter((event) => event.type === "session_before_fork")).toEqual([
      expect.objectContaining({ position: "before" }),
      expect.objectContaining({ position: "before" }),
      expect.objectContaining({ position: "at" }),
    ]);
    expect(events.filter((event) => event.type === "session_start")).toEqual([
      expect.objectContaining({ reason: "startup" }),
      expect.objectContaining({ reason: "fork" }),
      expect.objectContaining({ reason: "fork" }),
      expect.objectContaining({ reason: "new" }),
    ]);
    expect(events.some((event) => event.type === "session_shutdown")).toBe(false);
  } finally {
    await conversation.close();
    Reflect.deleteProperty(globalThis, "__goldfinchBranchTest");
  }
});

it("rejects stale fork selections and empty clones", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const source = SessionManager.create(cwd, join(root, "sessions"));
  const conversation = createConversation(
    () => {},
    () => {},
  );
  try {
    expect(await conversation.open(source)).toBe(true);
    await rejects(
      conversation.startBranch({ sessionId: source.getSessionId(), kind: "clone" }, prepare),
      /no history to clone/i,
    );
    const first = source.appendMessage({ role: "user", content: "First", timestamp: 1 });
    source.appendMessage({ role: "user", content: "Second", timestamp: 2 });
    await rejects(
      conversation.startBranch(
        {
          sessionId: source.getSessionId(),
          kind: "fork",
          targetId: first,
          expectedLeafId: first,
        },
        prepare,
      ),
      /History changed/,
    );
  } finally {
    await conversation.close();
  }
});

it("refuses clear during active work and preserves queued input and handoff", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const source = SessionManager.create(cwd, join(root, "sessions"));
  const { fauxProvider, fauxAssistantMessage } = await loadFaux();
  const provider = fauxProvider({ tokensPerSecond: 50, tokenSize: { min: 1, max: 1 } });
  provider.setResponses([fauxAssistantMessage("Long enough to remain active")]);
  const original = piSession.startPiSession;
  const start = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
    const result = await original(options);
    if (result) result.session.agent.streamFunction = provider.provider.streamSimple;
    return result;
  });
  let markStreaming!: () => void;
  const streaming = new Promise<void>((resolve) => (markStreaming = resolve));
  const conversation = createConversation(
    (event) => {
      if (event.type === "conversation-event" && event.event.type === "message_update")
        markStreaming();
    },
    () => {},
  );
  try {
    expect(await conversation.open(source)).toBe(true);
    const prompt = conversation.prompt(source.getSessionId(), "First");
    await streaming;
    expect(() =>
      conversation.startBranch({ sessionId: source.getSessionId(), kind: "clear" }, prepare),
    ).toThrow(/active work/i);
    await conversation.prompt(source.getSessionId(), "Queued", undefined, "followUp");
    expect(() =>
      conversation.startBranch({ sessionId: source.getSessionId(), kind: "clear" }, prepare),
    ).toThrow(/queued/i);
    expect(conversation.snapshot().session?.sessionId).toBe(source.getSessionId());
    expect(conversation.snapshot().session?.queues?.followUp).toContain("Queued");
    const handoff = await conversation.startHandoffDestination(
      source.getSessionId(),
      { provider: "anthropic", modelId: "claude-haiku-4-5", thinkingLevel: "off" },
      prepare,
      prepare,
    );
    expect(handoff.status).toBe("created");
    await prompt;
    expect(JSON.stringify(source.getEntries())).toContain('"Queued"');
  } finally {
    await conversation.close();
    start.mockRestore();
  }
});

it("refuses clear when an idle source has queued messages", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const source = SessionManager.create(cwd, join(root, "sessions"));
  const original = piSession.startPiSession;
  let session: Pi.AgentSession | undefined;
  const start = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
    const result = await original(options);
    session = result?.session;
    return result;
  });
  const conversation = createConversation(
    () => {},
    () => {},
  );
  try {
    expect(await conversation.open(source)).toBe(true);
    if (!session) throw new Error("Missing source session");
    await session.followUp("Queued");
    expect(conversation.snapshot().session?.idle).toBe(true);
    expect(() =>
      conversation.startBranch({ sessionId: source.getSessionId(), kind: "clear" }, prepare),
    ).toThrow(/queued|pending/i);
    expect(conversation.snapshot().session?.queues?.followUp).toEqual(["Queued"]);
  } finally {
    session?.clearQueue();
    await conversation.close();
    start.mockRestore();
  }
});

it("rechecks queued work after a clear hook and prevents concurrent submissions", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  Reflect.set(globalThis, "__goldfinchClearHook", { entered, release });
  await writeFile(
    join(cwd, ".pi", "extensions", "clear-hook.js"),
    `export default (pi) => pi.on("session_before_switch", async () => {
      globalThis.__goldfinchClearHook.entered.resolve();
      await globalThis.__goldfinchClearHook.release.promise;
    });`,
  );
  const source = SessionManager.create(cwd, join(root, "sessions"));
  const original = piSession.startPiSession;
  let session: Pi.AgentSession | undefined;
  const start = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
    const result = await original(options);
    session = result?.session;
    return result;
  });
  const conversation = createConversation(
    () => {},
    () => {},
  );
  try {
    expect(await conversation.open(source)).toBe(true);
    const pending = conversation.startBranch(
      { sessionId: source.getSessionId(), kind: "clear" },
      prepare,
    );
    await entered.promise;
    expect(() => conversation.prompt(source.getSessionId(), "Concurrent")).toThrow(/busy/i);
    if (!session) throw new Error("Missing source session");
    await session.followUp("Queued during hook");
    release.resolve();
    await rejects(pending, /queued/i);
    expect(conversation.snapshot().session?.sessionId).toBe(source.getSessionId());
    expect(conversation.snapshot().session?.queues?.followUp).toEqual(["Queued during hook"]);
  } finally {
    release.resolve();
    session?.clearQueue();
    await conversation.close();
    start.mockRestore();
    Reflect.deleteProperty(globalThis, "__goldfinchClearHook");
  }
});

it("waits for the active turn and queue before cloning", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const source = SessionManager.create(cwd, join(root, "sessions"));
  const { fauxProvider, fauxAssistantMessage } = await loadFaux();
  const provider = fauxProvider({ tokensPerSecond: 20, tokenSize: { min: 1, max: 1 } });
  provider.setResponses([
    fauxAssistantMessage("Long enough to keep the source streaming"),
    fauxAssistantMessage("Queued response"),
  ]);
  const original = piSession.startPiSession;
  const start = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
    const result = await original(options);
    if (result) result.session.agent.streamFunction = provider.provider.streamSimple;
    return result;
  });
  let markStreaming!: () => void;
  const streaming = new Promise<void>((resolve) => (markStreaming = resolve));
  const conversation = createConversation(
    (event) => {
      if (event.type === "conversation-event" && event.event.type === "message_update")
        markStreaming();
    },
    () => {},
  );
  try {
    expect(await conversation.open(source)).toBe(true);
    const prompt = conversation.prompt(source.getSessionId(), "First");
    await streaming;
    await conversation.prompt(source.getSessionId(), "Queued", undefined, "followUp");
    const pending = conversation.startBranch(
      { sessionId: source.getSessionId(), kind: "clone" },
      prepare,
    );
    expect(conversation.snapshot().session?.queues?.followUp).toContain("Queued");
    await prompt;
    const clone = await pending;
    if (clone.status !== "created") throw new Error("Clone was unexpectedly canceled");
    expect(
      JSON.stringify(
        SessionManager.open(clone.sessionFile, source.getSessionDir(), cwd).getBranch(),
      ),
    ).toContain('"Queued"');
    expect(JSON.stringify(source.getEntries())).toContain('"Queued"');
    expect(conversation.snapshot().session?.sessionId).toBe(source.getSessionId());
  } finally {
    await conversation.close();
    start.mockRestore();
  }
});

it("keeps a late fork in the background when the user switches during a hook", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  await writeFile(
    join(cwd, ".pi", "extensions", "confirm-fork.js"),
    `export default (pi) => pi.on("session_before_fork", async (_event, ctx) =>
      ({ cancel: !(await ctx.ui.confirm("Fork", "Continue?")) }));`,
  );
  const source = SessionManager.create(cwd, join(root, "sessions"));
  const target = source.appendMessage({ role: "user", content: "First", timestamp: 1 });
  const other = SessionManager.create(cwd, join(root, "sessions"));
  let arrived!: () => void;
  const questionArrived = new Promise<void>((resolve) => (arrived = resolve));
  const conversation = createConversation(
    (event) => {
      if (event.type === "conversation-state" && event.session?.inputs.length) arrived();
    },
    () => {},
  );
  try {
    expect(await conversation.open(source)).toBe(true);
    const pending = conversation.startBranch(
      {
        sessionId: source.getSessionId(),
        kind: "fork",
        targetId: target,
        expectedLeafId: source.getLeafId(),
      },
      prepare,
    );
    await questionArrived;
    const request = conversation.snapshot().session?.inputs[0];
    if (!request) throw new Error("Missing fork confirmation");
    expect(await conversation.open(other)).toBe(true);
    conversation.respond({ sessionId: request.sessionId, id: request.id, value: true });
    const fork = await pending;
    expect(fork.status).toBe("created");
    expect(conversation.snapshot().session?.sessionId).toBe(other.getSessionId());
    if (fork.status === "created") expect(conversation.hasRetained(fork.sessionId)).toBe(true);
  } finally {
    await conversation.close();
  }
});

it("keeps the destination unavailable until its restored draft is prepared", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const source = SessionManager.create(cwd, join(root, "sessions"));
  const target = source.appendMessage({ role: "user", content: "Restore me", timestamp: 1 });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  let prepared!: (manager: SessionManager) => void;
  const preparationStarted = new Promise<SessionManager>((resolve) => (prepared = resolve));
  const conversation = createConversation(
    () => {},
    () => {},
  );
  try {
    expect(await conversation.open(source)).toBe(true);
    const pending = conversation.startBranch(
      {
        sessionId: source.getSessionId(),
        kind: "fork",
        targetId: target,
        expectedLeafId: source.getLeafId(),
      },
      async (manager, text) => {
        expect(text).toBe("Restore me");
        prepared(manager);
        await gate;
      },
    );
    const destination = await preparationStarted;
    expect(() => conversation.assertCanOpen(destination)).toThrow("finish preparing");
    expect(() => conversation.open(destination)).toThrow("finish preparing");
    expect(conversation.snapshot().session?.sessionId).toBe(source.getSessionId());
    release();
    const result = await pending;
    expect(result.status).toBe("created");
    expect(await conversation.open(destination)).toBe(true);
  } finally {
    release();
    await conversation.close();
  }
});

it("returns the fork text while preserving the source session", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const source = SessionManager.create(cwd, join(root, "sessions"));
  const target = source.appendMessage({ role: "user", content: "Restore me", timestamp: 1 });
  const conversation = createConversation(
    () => {},
    () => {},
  );
  try {
    expect(await conversation.open(source)).toBe(true);
    const fork = await conversation.startBranch(
      {
        sessionId: source.getSessionId(),
        kind: "fork",
        targetId: target,
        expectedLeafId: source.getLeafId(),
      },
      async () => {},
    );
    if (fork.status !== "created") throw new Error("Fork was unexpectedly canceled");
    expect(fork.selectedText).toBe("Restore me");
    expect(conversation.snapshot().session?.sessionId).toBe(source.getSessionId());
    expect(conversation.retainedManager(cwd, fork.sessionFile)?.getSessionId()).toBe(
      fork.sessionId,
    );
  } finally {
    await conversation.close();
  }
});
