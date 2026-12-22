import { afterEach, expect, it, spyOn } from "bun:test";
import { rejects } from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type AgentSession, ProjectTrustStore } from "@earendil-works/pi-coding-agent";
import { transcriptMessages } from "../../../../../../web/src/transcript/data/transcript-messages";
import { createConversation } from "../../conversation";
import * as piSession from "../../../sessions/session";
import { cleanupFixtures, fixture, loadFaux } from "../../../test-fixture";
import { waitFor } from "../../../../test-support/wait";

afterEach(cleanupFixtures);

const red = {
  type: "image",
  mimeType: "image/png",
  data: "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEUlEQVR4nGP4z8DwH4QZYAwAR8oH+WdZbrcAAAAASUVORK5CYII=",
} as const;
const blue = {
  ...red,
  data: "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEElEQVR4nGNgYPj/H4KhDAA/0gf5tBJPzQAAAABJRU5ErkJggg==",
} as const;

async function setup(compaction = false) {
  const { cwd, agentDir, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  let release!: () => void;
  let markStarted!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const started = new Promise<void>((resolve) => (markStarted = resolve));
  if (compaction) {
    await writeFile(
      join(agentDir, "settings.json"),
      JSON.stringify({ compaction: { enabled: false, keepRecentTokens: 10 } }),
    );
    for (let index = 0; index < 3; index++) {
      manager.appendMessage({ role: "user", content: "previous ".repeat(100), timestamp: index });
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
        timestamp: index,
      });
    }
  }
  let conversation: ReturnType<typeof createConversation> | undefined;
  let restoreStart = () => {};
  const close = async () => {
    release();
    try {
      await conversation?.close();
    } finally {
      restoreStart();
      Reflect.deleteProperty(globalThis, "__goldfinchAttachmentCompaction");
    }
  };
  try {
    if (compaction) {
      Reflect.set(globalThis, "__goldfinchAttachmentCompaction", { gate, markStarted });
      await writeFile(
        join(cwd, ".pi", "extensions", "attachment-queue.js"),
        `export default (pi) => {
          pi.on("session_before_compact", async (event) => {
            globalThis.__goldfinchAttachmentCompaction.markStarted();
            await globalThis.__goldfinchAttachmentCompaction.gate;
            return { compaction: {
              summary: "Fixture summary",
              firstKeptEntryId: event.preparation.firstKeptEntryId,
              tokensBefore: event.preparation.tokensBefore
            } };
          });
        };`,
      );
    }
    const { fauxProvider, fauxAssistantMessage } = await loadFaux();
    const provider = fauxProvider({ tokensPerSecond: 50, tokenSize: { min: 1, max: 1 } });
    provider.setResponses([
      fauxAssistantMessage("Long initial response with enough content to remain active"),
      fauxAssistantMessage("Long queued response with enough content to remain active"),
      fauxAssistantMessage("Final response"),
    ]);
    let runtime: AgentSession | undefined;
    const original = piSession.startPiSession;
    const start = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
      const result = await original(options);
      if (result) {
        runtime = result.session;
        runtime.agent.streamFunction = provider.provider.streamSimple;
      }
      return result;
    });
    restoreStart = () => start.mockRestore();
    const errors: Error[] = [];
    conversation = createConversation(
      () => {},
      (error) => errors.push(error),
    );
    expect(await conversation.open(manager)).toBe(true);
    if (!runtime) throw new Error("Missing runtime");
    return { manager, conversation, runtime, started, release, errors, close };
  } catch (error) {
    try {
      await close();
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], "Cannot clean up attachment queue fixture");
    }
    throw error;
  }
}

it("recalls duplicate queued text and image-only messages after one image is delivered", async () => {
  const f = await setup();
  try {
    const id = f.manager.getSessionId();
    const initial = f.conversation.prompt(id, "initial");
    await waitFor(() => f.runtime.isStreaming);
    await f.conversation.prompt(id, "same", undefined, "steer", [red]);
    await f.conversation.prompt(id, "same", undefined, "steer", [blue]);
    await f.conversation.prompt(id, "", undefined, "followUp", [red]);
    expect(f.conversation.snapshot().session?.queues).toEqual({
      steering: ["same", "same"],
      followUp: [""],
    });
    await waitFor(
      () =>
        f.runtime.getSteeringMessages().length === 1 &&
        f.manager
          .getEntries()
          .some(
            (entry) =>
              entry.type === "message" &&
              entry.message.role === "user" &&
              JSON.stringify(entry.message.content).includes('"type":"image"'),
          ),
    );
    const users = f.manager
      .getEntries()
      .filter((entry) => entry.type === "message" && entry.message.role === "user");
    expect(JSON.stringify(users.at(-1))).toContain('"type":"image"');
    expect(f.conversation.recallQueues(id)).toBe(2);
    expect(f.conversation.snapshot().session?.recalls).toEqual([
      expect.objectContaining({ steering: ["same"], followUp: [""] }),
    ]);
    await initial;
    expect(f.errors).toEqual([]);
  } finally {
    await f.close();
  }
});

it("delivers compaction-queued steering and image-only follow-up attachments", async () => {
  const f = await setup(true);
  try {
    const compact = f.runtime.compact();
    void compact.catch(() => {});
    await f.started;
    const id = f.manager.getSessionId();
    await f.conversation.prompt(id, "queued", undefined, "steer", [red]);
    await f.conversation.prompt(id, "", undefined, "followUp", [blue]);
    expect(f.conversation.snapshot().session?.queues).toEqual({
      steering: ["queued"],
      followUp: [""],
    });
    f.release();
    await compact;
    await waitFor(() => {
      const users = f.manager
        .getEntries()
        .filter((entry) => entry.type === "message" && entry.message.role === "user");
      return users.length === 5 && f.runtime.isIdle;
    });
    const users = f.manager
      .getEntries()
      .filter((entry) => entry.type === "message" && entry.message.role === "user");
    expect(JSON.stringify(users.at(-2))).toContain('"type":"image"');
    expect(JSON.stringify(users.at(-1))).toContain('"type":"image"');
    const images = users.slice(-2).map((entry) => {
      if (entry.type !== "message" || entry.message.role !== "user")
        throw new Error("Missing user");
      const content = entry.message.content;
      if (!Array.isArray(content)) throw new Error("Missing image content");
      return content.find((part) => part.type === "image")?.data;
    });
    expect(images[0]).toBeTruthy();
    expect(images[1]).toBeTruthy();
    expect(images[0]).not.toBe(images[1]);
    expect(f.conversation.snapshot().session?.queues).toEqual({ steering: [], followUp: [] });
    expect(f.errors).toEqual([]);
  } finally {
    await f.close();
  }
});

it("rejects blocked images before adding them to the compaction queue", async () => {
  const f = await setup(true);
  try {
    const compact = f.runtime.compact();
    void compact.catch(() => {});
    await f.started;
    f.runtime.settingsManager.applyOverrides({ images: { blockImages: true } });
    const id = f.manager.getSessionId();
    for (const mode of ["steer", "followUp"] as const) {
      await rejects(
        f.conversation.prompt(id, "keep this draft", undefined, mode, [red]),
        /Image attachments are blocked/,
      );
    }
    expect(f.conversation.snapshot().session?.queues).toEqual({ steering: [], followUp: [] });
    expect(JSON.stringify(f.manager.getEntries())).not.toContain("keep this draft");
    f.release();
    await compact;
    expect(f.errors).toEqual([]);
  } finally {
    await f.close();
  }
});

it("shows Pi image omission notes for immediate and queued messages", async () => {
  const f = await setup();
  try {
    const id = f.manager.getSessionId();
    const invalid = { ...red, data: "aGVsbG8=" };
    await f.conversation.prompt(id, "immediate", undefined, "steer", [invalid]);
    const running = f.conversation.prompt(id, "start");
    await waitFor(() => f.runtime.isStreaming);
    await f.conversation.prompt(id, "queued", undefined, "followUp", [invalid]);
    await running;
    await waitFor(() => f.runtime.isIdle);
    const state = f.conversation.snapshot().session;
    if (!state) throw new Error("Missing session");
    const userText = transcriptMessages(state)
      .filter((message) => message.role === "user")
      .flatMap((message) => message.parts)
      .flatMap((part) => (part.type === "text" ? [part.text] : []));
    expect(userText.filter((text) => text.includes("[Image omitted:"))).toHaveLength(2);
    expect(userText.some((text) => text.startsWith("immediate"))).toBe(true);
    expect(userText.some((text) => text.startsWith("queued"))).toBe(true);
    expect(f.errors).toEqual([]);
  } finally {
    await f.close();
  }
});
