import { describe, expect, it, spyOn } from "bun:test";
import {
  type AgentSession,
  type AgentSessionEvent,
  type AgentSessionEventListener,
  SessionManager,
} from "@earendil-works/pi-coding-agent";
import { createTranscript } from "./transcript";

function fixture(sessionManager = SessionManager.inMemory(process.cwd())) {
  let listener: AgentSessionEventListener | undefined;
  const events: Parameters<Parameters<typeof createTranscript>[1]>[0][] = [];
  const errors: Error[] = [];
  const transcript = createTranscript(
    {
      sessionManager,
      subscribe(next) {
        listener = next;
        return () => {
          listener = undefined;
        };
      },
    },
    (event) => events.push(event),
    (error) => errors.push(error),
  );
  return {
    sessionManager,
    events,
    errors,
    transcript,
    emit(event: AgentSessionEvent) {
      listener?.(event);
    },
  };
}

describe("Pi transcript identity", () => {
  it("finds a completed message without copying the branch, even when later entries exist", async () => {
    const manager = SessionManager.inMemory(process.cwd());
    manager.appendMessage({ role: "user", content: "earlier", timestamp: 0 });
    const f = fixture(manager);
    const branch = spyOn(manager, "getBranch");
    try {
      const message = { role: "user" as const, content: "hello", timestamp: 1 };
      f.emit({ type: "message_start", message });
      f.emit({ type: "message_end", message });
      const entryId = manager.appendMessage(message);
      manager.appendMessage({ role: "user", content: "later", timestamp: 2 });
      await Promise.resolve();
      expect(branch).not.toHaveBeenCalled();
      const entry = f.transcript.snapshot().entries.find(({ entry }) => entry.id === entryId);
      expect(entry?.id).toBe(f.events[0]?.messageId);
      expect(f.errors).toEqual([]);
    } finally {
      branch.mockRestore();
      f.transcript.close();
    }
  });

  it("keeps live message IDs stable after Pi persists them and on reconnect", async () => {
    const f = fixture();
    const message = { role: "user" as const, content: "hello", timestamp: 1 };
    f.emit({ type: "message_start", message });
    const id = f.events[0]!.messageId;
    if (!id) throw new Error("Missing live message ID");
    expect(f.transcript.snapshot().streaming).toEqual({ id, message });

    f.emit({ type: "message_end", message });
    const entryId = f.sessionManager.appendMessage(message);
    await Promise.resolve();
    const entry = f.transcript.snapshot().entries[0];
    expect(entry?.id).toBe(id);
    expect(entry?.entry.id).toBe(entryId);
    expect(f.events.map(({ event }) => event.type)).toEqual(["message_start", "message_end"]);
    expect(f.events[1]?.messageId).toBe(id);
    expect(f.errors).toEqual([]);
    f.transcript.close();
  });

  it("keeps consecutive pre-persisted custom messages distinct in immediate snapshots", async () => {
    const f = fixture();
    const entries: { liveId: string; entryId: string }[] = [];
    for (const content of ["first", "same", "same"]) {
      const message = {
        role: "custom" as const,
        customType: "fixture",
        content,
        display: true,
        timestamp: 1,
      };
      const entryId = f.sessionManager.appendCustomMessageEntry(
        message.customType,
        message.content,
        message.display,
      );
      f.emit({ type: "message_start", message });
      const liveId = f.events.at(-1)?.messageId;
      if (!liveId) throw new Error("Missing live message ID");
      expect(f.transcript.snapshot().entries.at(-1)?.id).toBe(liveId);
      f.emit({ type: "message_end", message });
      entries.push({ liveId, entryId });
      expect(f.transcript.snapshot().entries.at(-1)?.id).toBe(liveId);
    }
    await Promise.resolve();
    expect(new Set(entries.map(({ liveId }) => liveId)).size).toBe(3);
    expect(
      f.transcript.snapshot().entries.map(({ id, entry }) => ({ liveId: id, entryId: entry.id })),
    ).toEqual(entries);
    expect(f.errors).toEqual([]);
    f.transcript.close();
  });

  it("does not mistake an earlier identical custom message for the new one", async () => {
    const f = fixture();
    const message = {
      role: "custom" as const,
      customType: "fixture",
      content: "same",
      display: true,
      timestamp: 1,
    };
    f.sessionManager.appendCustomMessageEntry(message.customType, message.content, message.display);
    f.emit({ type: "message_start", message });
    f.emit({ type: "message_end", message });
    const firstId = f.events.at(-1)?.messageId;
    if (!firstId) throw new Error("Missing first live message ID");
    await Promise.resolve();

    f.emit({ type: "message_start", message });
    f.emit({ type: "message_end", message });
    const secondId = f.events.at(-1)?.messageId;
    if (!secondId) throw new Error("Missing second live message ID");
    f.sessionManager.appendCustomMessageEntry(message.customType, message.content, message.display);
    await Promise.resolve();
    expect(f.transcript.snapshot().entries.map(({ id }) => id)).toEqual([firstId, secondId]);
    expect(f.errors).toEqual([]);
    f.transcript.close();
  });

  it("does not alias an identical message already in history", async () => {
    const manager = SessionManager.inMemory(process.cwd());
    const oldId = manager.appendCustomMessageEntry("fixture", "same", true);
    const f = fixture(manager);
    const message = {
      role: "custom" as const,
      customType: "fixture",
      content: "same",
      display: true,
      timestamp: 1,
    };
    f.emit({ type: "message_start", message });
    f.emit({ type: "message_end", message });
    await Promise.resolve();
    expect(f.transcript.snapshot().entries[0]?.id).toBe(oldId);
    expect(f.errors.map((error) => error.message)).toEqual([
      "Pi did not persist the completed message.",
    ]);
    f.transcript.close();
  });

  it("sends a streaming delta without repeating the cumulative message", () => {
    const f = fixture();
    const message: Extract<
      NonNullable<AgentSession["state"]["streamingMessage"]>,
      { role: "assistant" }
    > = {
      role: "assistant",
      content: [{ type: "text", text: "hello" }],
      api: "anthropic-messages",
      provider: "anthropic",
      model: "fixture",
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: "stop",
      timestamp: 2,
    };
    f.emit({ type: "message_start", message });
    f.emit({
      type: "message_update",
      message,
      assistantMessageEvent: {
        type: "text_delta",
        contentIndex: 0,
        delta: "hello",
        partial: message,
      },
    });
    expect(f.events[1]?.event).toEqual({
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "hello" },
    });
    expect(f.events[1]?.messageId).toBe(f.events[0]?.messageId);
    message.content.push({ type: "thinking", thinking: "redacted", redacted: true });
    f.emit({
      type: "message_update",
      message,
      assistantMessageEvent: { type: "thinking_start", contentIndex: 1, partial: message },
    });
    expect(f.events[2]?.event).toEqual({
      type: "message_update",
      assistantMessageEvent: { type: "thinking_start", contentIndex: 1 },
      contentBlock: { type: "thinking", thinking: "redacted", redacted: true },
    });
    f.transcript.close();
  });

  it("snapshots only published content while Pi's partial message is ahead", () => {
    const f = fixture();
    const block = { type: "text" as const, text: "hello world" };
    const message = {
      role: "assistant",
      content: [block, { type: "text", text: "later" }],
    } as unknown as Extract<
      NonNullable<AgentSession["state"]["streamingMessage"]>,
      { role: "assistant" }
    >;
    const update = (
      assistantMessageEvent: Extract<
        AgentSessionEvent,
        { type: "message_update" }
      >["assistantMessageEvent"],
    ) => f.emit({ type: "message_update", message, assistantMessageEvent });
    const content = () => f.transcript.snapshot().streaming?.message;

    f.emit({ type: "message_start", message });
    expect(f.events[0]?.event).toMatchObject({ message: { content: [] } });
    expect(content()).toMatchObject({ content: [] });

    update({ type: "text_start", contentIndex: 0, partial: message });
    expect(f.events.at(-1)?.event).toMatchObject({ contentBlock: { type: "text", text: "" } });
    expect(content()).toMatchObject({ content: [{ type: "text", text: "" }] });
    update({ type: "text_delta", contentIndex: 0, delta: "hello", partial: message });
    expect(content()).toMatchObject({ content: [{ type: "text", text: "hello" }] });

    f.emit({ type: "message_end", message });
    expect(f.transcript.snapshot().streaming).toBeUndefined();
    f.transcript.close();
  });

  it("reports when Pi did not persist the expected message", async () => {
    const f = fixture();
    const message = { role: "user" as const, content: "hello", timestamp: 1 };
    f.emit({ type: "message_start", message });
    f.emit({ type: "message_end", message });
    await Promise.resolve();
    expect(f.errors.map((error) => error.message)).toEqual([
      "Pi did not persist the completed message.",
    ]);
    f.transcript.close();
  });
});
