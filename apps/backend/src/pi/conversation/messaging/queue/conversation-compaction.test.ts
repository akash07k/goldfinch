import { afterEach, expect, it, spyOn } from "bun:test";
import { rejects } from "node:assert/strict";
import { unlink } from "node:fs/promises";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { cleanupFixtures, loadFaux } from "../../../test-fixture";
import { setup } from "./conversation-compaction.fixture";
import { waitFor } from "../../../../test-support/wait";

afterEach(cleanupFixtures);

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

    let releaseAgain!: () => void;
    f.control.gate = new Promise<void>((resolve) => (releaseAgain = resolve));
    const startedAgain = new Promise<void>((resolve) => (f.control.markStarted = resolve));
    f.manager.appendMessage({ role: "user", content: "more ".repeat(100), timestamp: 10 });
    const compactAgain = f.runtime.compact();
    void compactAgain.catch(() => {});
    await startedAgain;
    expect(() => f.conversation.prompt(f.manager.getSessionId(), "behind held")).toThrow(
      "Queued messages are held",
    );
    expect(f.conversation.snapshot().session?.queues?.followUp).toEqual(["not yet sent"]);
    releaseAgain();
    await compactAgain.catch(() => {});
  } finally {
    failure.mockRestore();
    await f.close();
  }
});

it("preserves an interrupted compaction delivery when Stop catches preflight", async () => {
  const f = await setup();
  let releaseInput!: () => void;
  const inputGate = new Promise<void>((resolve) => (releaseInput = resolve));
  let markHeld!: () => void;
  const held = new Promise<void>((resolve) => (markHeld = resolve));
  f.control.input = async (text) => {
    if (text === "interrupted delivery") {
      markHeld();
      await inputGate;
    }
  };
  try {
    const compact = f.runtime.compact();
    void compact.catch(() => {});
    await f.started;
    await f.conversation.prompt(f.manager.getSessionId(), "interrupted delivery");
    f.release();
    await compact;
    await held;
    const stopping = f.conversation.stop(f.manager.getSessionId());
    releaseInput();
    await stopping;
    await waitFor(() => Boolean(f.conversation.snapshot().session?.recalls?.length));
    expect(f.conversation.snapshot().session?.recalls).toEqual([
      expect.objectContaining({ steering: ["interrupted delivery"], uncertain: true }),
    ]);
    expect(f.provider.state.callCount).toBe(0);
  } finally {
    releaseInput();
    await f.close();
  }
});

it("reports a failed automatic compaction", async () => {
  const f = await setup(true);
  try {
    const { fauxAssistantMessage } = await loadFaux();
    // Delayed factories: Pi ignores a reply stamped in the same millisecond as the compaction.
    const overflow = async () => {
      await Bun.sleep(2);
      return fauxAssistantMessage("", { stopReason: "error", errorMessage: "too many tokens" });
    };
    f.provider.setResponses([overflow, overflow]);
    f.release();
    await f.conversation.prompt(f.manager.getSessionId(), "initial").catch(() => {});
    await waitFor(() => f.compactionEvents.length > 1);
    expect(f.notices).toContainEqual(expect.stringContaining("Context overflow recovery failed"));
  } finally {
    await f.close();
  }
});

it("delivers compaction messages into Pi's overflow retry", async () => {
  const f = await setup(true);
  try {
    const { fauxAssistantMessage } = await loadFaux();
    f.provider.setResponses([
      fauxAssistantMessage("", { stopReason: "error", errorMessage: "too many tokens" }),
      fauxAssistantMessage("retried"),
      fauxAssistantMessage("follow-up"),
    ]);
    const running = f.conversation.prompt(f.manager.getSessionId(), "initial");
    void running.catch(() => {});
    await Promise.race([
      f.started,
      running.then(() => {
        throw new Error("Run settled without automatic compaction");
      }),
    ]);
    expect(f.conversation.snapshot().session?.canSend).toBe(true);
    await f.conversation.prompt(f.manager.getSessionId(), "retry steering");
    await f.conversation.prompt(f.manager.getSessionId(), "retry follow-up", undefined, "followUp");
    f.release();
    await running;
    await waitFor(() => f.runtime.isIdle);
    expect(f.compactionEvents).toContainEqual(
      expect.objectContaining({ type: "compaction_end", willRetry: true }),
    );
    const messages = JSON.stringify(f.manager.getEntries());
    expect(messages).toContain("retry steering");
    expect(messages).toContain("retry follow-up");
    expect(f.conversation.snapshot().session?.queues).toEqual({ steering: [], followUp: [] });
    expect(f.errors).toEqual([]);
  } finally {
    await f.close();
  }
});

it("delivers compaction messages into a run that compacts between turns", async () => {
  const f = await setup(true);
  try {
    const { fauxAssistantMessage, fauxToolCall } = await loadFaux();
    f.provider.setResponses([
      fauxAssistantMessage([fauxToolCall("read", { path: "missing" })], { stopReason: "toolUse" }),
      async () => {
        // Held until the message reaches Pi, which cannot happen if delivery waits for this run.
        await waitFor(() => f.runtime.getSteeringMessages().includes("mid-run steering"));
        return fauxAssistantMessage("answered first");
      },
      fauxAssistantMessage("answered steering"),
    ]);
    spyOn(
      f.runtime as unknown as { _exceedsCompactionThreshold: () => boolean },
      "_exceedsCompactionThreshold",
    ).mockReturnValueOnce(true);
    const running = f.conversation.prompt(f.manager.getSessionId(), "initial");
    void running.catch(() => {});
    await f.started;
    await f.conversation.prompt(f.manager.getSessionId(), "mid-run steering");
    f.release();
    await running;
    const messages = f.manager.getEntries().flatMap((entry) => {
      if (entry.type !== "message") return [];
      return [JSON.stringify(entry.message)];
    });
    const position = (text: string) => messages.findIndex((message) => message.includes(text));
    expect(position("mid-run steering")).toBeGreaterThan(position("answered first"));
    expect(position("answered steering")).toBeGreaterThan(position("mid-run steering"));
    expect(f.errors).toEqual([]);
  } finally {
    await f.close();
  }
});

it("recalls a retry message admitted while Stop is settling", async () => {
  const f = await setup(true);
  let releaseInput!: () => void;
  const inputGate = new Promise<void>((resolve) => (releaseInput = resolve));
  let releaseAbort!: () => void;
  const abortGate = new Promise<void>((resolve) => (releaseAbort = resolve));
  let markHeld!: () => void;
  const held = new Promise<void>((resolve) => (markHeld = resolve));
  f.control.input = async (text) => {
    if (text === "late retry message") {
      markHeld();
      await inputGate;
    }
  };
  try {
    const { fauxAssistantMessage } = await loadFaux();
    f.provider.setResponses([
      fauxAssistantMessage("", { stopReason: "error", errorMessage: "too many tokens" }),
      fauxAssistantMessage("Long enough to remain streaming while Stop begins"),
    ]);
    const running = f.conversation.prompt(f.manager.getSessionId(), "initial");
    void running.catch(() => {});
    await f.started;
    await f.conversation.prompt(f.manager.getSessionId(), "late retry message");
    f.release();
    await held;
    await waitFor(() => f.provider.state.callCount === 2);
    expect(f.runtime.isStreaming).toBe(true);
    const abort = f.runtime.abort.bind(f.runtime);
    const delayedAbort = spyOn(f.runtime, "abort").mockImplementation(async () => {
      await abortGate;
      await abort();
    });
    try {
      const stopping = f.conversation.stop(f.manager.getSessionId());
      releaseInput();
      await waitFor(() => f.runtime.getSteeringMessages().includes("late retry message"));
      releaseAbort();
      await Promise.all([stopping, running]);
      expect(f.conversation.snapshot().session?.recalls).toEqual([
        expect.objectContaining({ steering: ["late retry message"], uncertain: false }),
      ]);
      expect(f.errors).toEqual([]);
    } finally {
      delayedAbort.mockRestore();
    }
  } finally {
    releaseInput();
    releaseAbort();
    await f.close();
  }
});

it("flushes a completed compaction with steering before follow-up", async () => {
  const f = await setup();
  try {
    const compact = f.runtime.compact();
    void compact.catch(() => {});
    await f.started;
    await f.conversation.prompt(f.manager.getSessionId(), "first queued");
    await f.conversation.prompt(
      f.manager.getSessionId(),
      "follow-up queued",
      undefined,
      "followUp",
    );
    await f.conversation.prompt(f.manager.getSessionId(), "second steering");
    f.release();
    await compact;
    await waitFor(() => {
      const users = f.manager
        .getEntries()
        .filter((entry) => entry.type === "message" && entry.message.role === "user");
      return users.length === 6 && f.runtime.isIdle;
    });
    const users = f.manager.getEntries().flatMap((entry) => {
      if (entry.type !== "message" || entry.message.role !== "user") return [];
      return [JSON.stringify(entry.message.content)];
    });
    expect(users.slice(3).map((text) => JSON.parse(text)[0].text)).toEqual([
      "first queued",
      "second steering",
      "follow-up queued",
    ]);
    expect(f.conversation.snapshot().session?.queues).toEqual({ steering: [], followUp: [] });
    expect(f.errors).toEqual([]);
  } finally {
    await f.close();
  }
});

it("flushes queued messages after Stop cancels compaction", async () => {
  const f = await setup();
  try {
    const compact = f.conversation.compact(f.manager.getSessionId());
    const canceled = compact.catch((error: unknown) => error);
    await f.started;
    await f.conversation.prompt(f.manager.getSessionId(), "after cancellation");
    const stopping = f.conversation.stop(f.manager.getSessionId());
    f.release();
    await stopping;
    expect(await canceled).toBeInstanceOf(Error);
    await waitFor(() => f.provider.state.callCount > 0 && f.runtime.isIdle);
    expect(
      f.manager
        .getEntries()
        .some(
          (entry) =>
            entry.type === "message" &&
            entry.message.role === "user" &&
            JSON.stringify(entry.message.content).includes("after cancellation"),
        ),
    ).toBe(true);
    expect(f.notices).toContain("Compaction canceled. Queued messages may start new work.");
    expect(f.notices).toContain("Sending queued messages after compaction.");
    expect(f.errors).toEqual([]);
  } finally {
    await f.close();
  }
});

it("does not mention queued messages when a canceled compaction has none", async () => {
  const f = await setup();
  try {
    const canceled = f.runtime.compact().catch((error: unknown) => error);
    await f.started;
    const stopping = f.conversation.stop(f.manager.getSessionId());
    f.release();
    await stopping;
    expect(await canceled).toBeInstanceOf(Error);
    expect(f.notices).toContain("Compaction canceled.");
  } finally {
    await f.close();
  }
});

it("does not flush pending messages after confirmed Quit", async () => {
  const f = await setup();
  try {
    const compact = f.runtime.compact();
    const canceled = compact.catch((error: unknown) => error);
    await f.started;
    await f.conversation.prompt(f.manager.getSessionId(), "do not dispatch");
    expect(f.conversation.prepareQuit()).toEqual([
      expect.objectContaining({ sessionId: f.manager.getSessionId(), queued: true }),
    ]);
    const closing = f.conversation.close();
    f.release();
    await closing;
    expect(await canceled).toBeInstanceOf(Error);
    expect(f.provider.state.callCount).toBe(0);
  } finally {
    await f.close();
  }
});

it("keeps an already-started flush in flight during confirmed Quit", async () => {
  const f = await setup();
  let releaseInput!: () => void;
  const inputGate = new Promise<void>((resolve) => (releaseInput = resolve));
  let markHeld!: () => void;
  const held = new Promise<void>((resolve) => (markHeld = resolve));
  f.control.input = async (text) => {
    if (text === "in-flight delivery") {
      markHeld();
      await inputGate;
    }
  };
  try {
    const compact = f.runtime.compact();
    void compact.catch(() => {});
    await f.started;
    await f.conversation.prompt(f.manager.getSessionId(), "in-flight delivery");
    f.release();
    await compact;
    await held;
    expect(f.conversation.prepareQuit()).toEqual([
      expect.objectContaining({ sessionId: f.manager.getSessionId() }),
    ]);
    let closed = false;
    const closing = f.conversation.close().then(() => (closed = true));
    await Bun.sleep(20);
    expect(closed).toBe(false);
    releaseInput();
    await closing;
    expect(f.provider.state.callCount).toBe(0);
    await waitFor(() =>
      f.errors.some((error) => /interrupted during preflight/.test(error.message)),
    );
  } finally {
    releaseInput();
    await f.close();
  }
});

it("delivers a queued compaction message to its originating session after switching", async () => {
  const f = await setup();
  try {
    const compact = f.runtime.compact();
    void compact.catch(() => {});
    await f.started;
    await f.conversation.prompt(f.manager.getSessionId(), "original session only");
    const other = SessionManager.inMemory(f.cwd);
    expect(await f.conversation.open(other)).toBe(true);
    f.release();
    await compact;
    await waitFor(() => f.provider.state.callCount > 0 && f.runtime.isIdle);
    expect(JSON.stringify(f.manager.getEntries())).toContain("original session only");
    expect(JSON.stringify(other.getEntries())).not.toContain("original session only");
    expect(f.conversation.snapshot().session?.sessionId).toBe(other.getSessionId());
  } finally {
    await f.close();
  }
});

it("continues compaction delivery while Quit confirmation is pending", async () => {
  const f = await setup();
  try {
    const compact = f.runtime.compact();
    void compact.catch(() => {});
    await f.started;
    await f.conversation.prompt(f.manager.getSessionId(), "pending confirmation");
    f.conversation.prepareQuit();
    f.release();
    await compact;
    await waitFor(() => f.provider.state.callCount > 0 && f.runtime.isIdle);
    f.conversation.cancelQuit();
    expect(f.errors).toEqual([]);
  } finally {
    await f.close();
  }
});
