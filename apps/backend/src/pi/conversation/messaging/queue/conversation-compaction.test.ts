import { afterEach, expect, it, spyOn } from "bun:test";
import { rejects } from "node:assert/strict";
import { mkdir, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type AgentSession,
  ProjectTrustStore,
  SessionManager,
} from "@earendil-works/pi-coding-agent";
import { createConversation } from "../../conversation";
import * as piSession from "../../../sessions/session";
import { cleanupFixtures, fixture, loadFaux } from "../../../test-fixture";

afterEach(cleanupFixtures);

async function setup(autoCompaction = false, withSkill = false) {
  const { cwd, agentDir, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  await writeFile(
    join(agentDir, "settings.json"),
    JSON.stringify({ compaction: { enabled: autoCompaction, keepRecentTokens: 10 } }),
  );
  const skillFile = join(agentDir, "skills", "fixture", "SKILL.md");
  if (withSkill) {
    await mkdir(join(agentDir, "skills", "fixture"), { recursive: true });
    await writeFile(skillFile, "---\nname: fixture\ndescription: Fixture skill\n---\nInstructions");
  }
  for (let index = 0; index < 3; index++) {
    manager.appendMessage({
      role: "user",
      content: "previous ".repeat(100),
      timestamp: index * 2,
    });
    manager.appendMessage({
      role: "assistant",
      content: [{ type: "text", text: "answer ".repeat(100) }],
      api: "anthropic-messages",
      provider: "anthropic",
      model: "claude-sonnet-4-6",
      usage: {
        input: 10000,
        output: 100,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 10100,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: "stop",
      timestamp: index * 2 + 1,
    });
  }
  let markStarted!: () => void;
  const started = new Promise<void>((resolve) => (markStarted = resolve));
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const calls: string[] = [];
  const control: {
    gate: Promise<void>;
    markStarted: () => void;
    calls: string[];
    input?: (text: string) => Promise<void> | void;
    onEnd?: () => void;
  } = { gate, markStarted, calls };
  Reflect.set(globalThis, "__goldfinchCompaction", control);
  await writeFile(
    join(cwd, ".pi", "extensions", "fixture.js"),
    `export default (pi) => {
      pi.registerCommand("fixture", { handler: async (args) => {
        globalThis.__goldfinchCompaction.calls.push(args);
      } });
      pi.registerCommand("broken", { handler: async () => {
        throw new Error("Fixture command failure");
      } });
      pi.on("input", async (event) => {
        await globalThis.__goldfinchCompaction.input?.(event.text);
        return { action: "continue" };
      });
      pi.on("session_before_compact", async (event) => {
        globalThis.__goldfinchCompaction.markStarted();
        if (event.customInstructions) globalThis.__goldfinchCompaction.calls.push(event.customInstructions);
        await globalThis.__goldfinchCompaction.gate;
        return { compaction: {
          summary: "Fixture summary",
          firstKeptEntryId: event.preparation.firstKeptEntryId,
          tokensBefore: event.preparation.tokensBefore
        } };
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
  const errors: Error[] = [];
  const notices: string[] = [];
  const compactionEvents: Array<{ type: string; willRetry?: boolean }> = [];
  const conversation = createConversation(
    (event) => {
      if (event.type === "conversation-notice") notices.push(event.message);
      if (event.type === "conversation-event" && event.event.type === "compaction_end") {
        compactionEvents.push(event.event);
        control.onEnd?.();
      }
    },
    (error) => errors.push(error),
  );
  expect(await conversation.open(manager)).toBe(true);
  if (!runtime) throw new Error("Missing runtime");
  const { fauxProvider, fauxAssistantMessage } = await loadFaux();
  const provider = fauxProvider({
    provider: "anthropic",
    api: "anthropic-messages",
    tokensPerSecond: 100,
    tokenSize: { min: 1, max: 1 },
  });
  provider.setResponses([
    fauxAssistantMessage("first"),
    fauxAssistantMessage("second"),
    fauxAssistantMessage("third"),
    fauxAssistantMessage("fourth"),
  ]);
  if (!runtime.model) throw new Error("Missing model");
  const modelProvider = runtime.modelRuntime.getProvider(runtime.model.provider);
  if (!modelProvider?.streamSimple) throw new Error("Missing model provider");
  const stream = spyOn(modelProvider, "streamSimple").mockImplementation(
    provider.provider.streamSimple,
  );
  return {
    manager,
    cwd,
    skillFile,
    runtime,
    conversation,
    provider,
    started,
    calls,
    errors,
    notices,
    compactionEvents,
    control,
    release,
    async close() {
      release();
      try {
        await conversation.close();
      } finally {
        stream.mockRestore();
        start.mockRestore();
        Reflect.deleteProperty(globalThis, "__goldfinchCompaction");
      }
    },
  };
}

async function waitFor(predicate: () => boolean) {
  const deadline = Date.now() + 5000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("Timed out waiting for compaction fixture");
    await Bun.sleep(5);
  }
}

it("queues and recalls compaction messages while registered commands execute immediately", async () => {
  const f = await setup();
  try {
    const { conversation, manager, runtime, started, calls, release, errors } = f;
    const compact = conversation.compact(manager.getSessionId(), "Focus on the changes");
    void compact.catch(() => {});
    await started;
    await rejects(conversation.compact(manager.getSessionId()), /settle before compacting/i);
    await rejects(conversation.reload(manager.getSessionId()), /activity to finish/i);
    expect(conversation.snapshot().session?.canSend).toBe(true);
    expect(conversation.snapshot().session?.activity).toBe("compacting");
    expect(() => conversation.prompt(manager.getSessionId(), "/not-a-command")).toThrow(
      /unknown.*not-a-command/i,
    );
    await conversation.prompt(manager.getSessionId(), "same");
    await conversation.prompt(manager.getSessionId(), "later", undefined, "followUp");
    await conversation.prompt(manager.getSessionId(), "same");
    await conversation.prompt(manager.getSessionId(), "/fixture one");
    await conversation.prompt(manager.getSessionId(), "/fixture two", undefined, "followUp");
    await rejects(
      conversation.prompt(manager.getSessionId(), "/broken"),
      /Fixture command failure/,
    );
    await rejects(
      conversation.prompt(manager.getSessionId(), "/broken", undefined, "followUp"),
      /Fixture command failure/,
    );
    expect(calls).toEqual(["Focus on the changes", "one", "two"]);
    expect(
      conversation
        .snapshot()
        .session?.diagnostics.filter((diagnostic) =>
          diagnostic.message.includes("Fixture command failure"),
        ),
    ).toHaveLength(2);
    expect(conversation.snapshot().session?.queues).toEqual({
      steering: ["same", "same"],
      followUp: ["later"],
    });

    expect(conversation.prepareQuit()).toEqual([
      expect.objectContaining({ sessionId: manager.getSessionId(), queued: true }),
    ]);
    conversation.cancelQuit();
    expect(conversation.recallQueues(manager.getSessionId())).toBe(3);
    expect(conversation.snapshot().session?.recalls).toEqual([
      expect.objectContaining({ steering: ["same", "same"], followUp: ["later"] }),
    ]);
    expect(runtime.isCompacting).toBe(true);
    release();
    await compact;
    expect(errors).toEqual([]);
  } finally {
    await f.close();
  }
});

it("serializes a new preflight against compaction delivery", async () => {
  const f = await setup();
  let releaseInput!: () => void;
  const inputGate = new Promise<void>((resolve) => (releaseInput = resolve));
  let markHeld!: () => void;
  const held = new Promise<void>((resolve) => (markHeld = resolve));
  let queuedReachedInput = false;
  let racing: Promise<void> | undefined;
  f.control.input = async (text) => {
    if (text === "racing input") {
      markHeld();
      await inputGate;
    }
    if (text === "queued input") queuedReachedInput = true;
  };
  try {
    const compact = f.runtime.compact();
    void compact.catch(() => {});
    await f.started;
    await f.conversation.prompt(f.manager.getSessionId(), "queued input");
    f.control.onEnd = () => {
      racing = f.conversation.prompt(f.manager.getSessionId(), "racing input");
      void racing.catch(() => {});
    };
    f.release();
    await compact;
    await held;
    await Bun.sleep(50);
    expect(queuedReachedInput).toBe(false);
    releaseInput();
    await racing;
    await waitFor(() => queuedReachedInput && f.runtime.isIdle);
  } finally {
    releaseInput();
    await f.close();
  }
});

it.each([false, true])(
  "preserves unreadable queued skills during compaction (retry: %s)",
  async (retry) => {
    const f = await setup(retry, true);
    try {
      if (retry) {
        const { fauxAssistantMessage } = await loadFaux();
        f.provider.setResponses([
          fauxAssistantMessage("", { stopReason: "error", errorMessage: "too many tokens" }),
          fauxAssistantMessage("retried"),
        ]);
      }
      const compact = retry
        ? f.conversation.prompt(f.manager.getSessionId(), "initial")
        : f.runtime.compact();
      void compact.catch(() => {});
      await f.started;
      await f.conversation.prompt(f.manager.getSessionId(), "/skill:fixture");
      await unlink(f.skillFile);
      f.release();
      await compact;
      await waitFor(() => f.conversation.snapshot().session?.recalls?.length === 1);
      expect(f.conversation.snapshot().session?.recalls).toEqual([
        expect.objectContaining({ steering: ["/skill:fixture"], uncertain: true }),
      ]);
      expect(f.conversation.snapshot().session?.diagnostics).toContainEqual(
        expect.objectContaining({ message: expect.stringContaining("Cannot expand skill") }),
      );
      expect(f.provider.state.callCount).toBe(retry ? 2 : 0);
    } finally {
      await f.close();
    }
  },
);

it("surfaces failed delivery without replay and preserves uncertain text for review", async () => {
  const f = await setup();
  const failure = spyOn(f.runtime, "prompt").mockRejectedValueOnce(
    new Error("Fixture delivery failure"),
  );
  try {
    const compact = f.runtime.compact();
    void compact.catch(() => {});
    await f.started;
    await f.conversation.prompt(f.manager.getSessionId(), "uncertain delivery");
    await f.conversation.prompt(f.manager.getSessionId(), "not yet sent", undefined, "followUp");
    f.release();
    await compact;
    await waitFor(() => f.conversation.snapshot().session?.recalls?.length === 1);
    expect(f.conversation.snapshot().session?.recalls).toEqual([
      expect.objectContaining({ steering: ["uncertain delivery"], uncertain: true }),
    ]);
    expect(f.conversation.snapshot().session?.queues).toEqual({
      steering: [],
      followUp: ["not yet sent"],
    });
    expect(f.conversation.snapshot().session?.diagnostics).toEqual([
      expect.objectContaining({
        type: "error",
        message: expect.stringContaining("Fixture delivery failure"),
      }),
    ]);
    expect(failure).toHaveBeenCalledTimes(1);
    expect(f.provider.state.callCount).toBe(0);
  } finally {
    failure.mockRestore();
    await f.close();
  }
});

