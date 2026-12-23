import { expect, spyOn } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type AgentSession, ProjectTrustStore } from "@earendil-works/pi-coding-agent";
import { createConversation } from "../../conversation";
import * as piSession from "../../../sessions/session";
import { fixture, loadFaux } from "../../../test-fixture";

// Captured once: a timed-out test leaves the spy installed, and re-reading would wrap it in itself.
const originalStartPiSession = piSession.startPiSession;

export async function setup(autoCompaction = false, withSkill = false) {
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
  let conversation: ReturnType<typeof createConversation> | undefined;
  let restoreStart = () => {};
  let restoreStream = () => {};
  const close = async () => {
    release();
    try {
      await conversation?.close();
    } finally {
      restoreStream();
      restoreStart();
      Reflect.deleteProperty(globalThis, "__goldfinchCompaction");
    }
  };
  try {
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
    const start = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
      const result = await originalStartPiSession(options);
      runtime = result?.session;
      return result;
    });
    restoreStart = () => start.mockRestore();
    const errors: Error[] = [];
    const notices: string[] = [];
    const compactionEvents: Array<{ type: string; willRetry?: boolean }> = [];
    conversation = createConversation(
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
    restoreStream = () => stream.mockRestore();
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
      close,
    };
  } catch (error) {
    try {
      await close();
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], "Cannot clean up compaction fixture");
    }
    throw error;
  }
}
