import { afterEach, expect, it, spyOn } from "bun:test";
import { rejects } from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ProjectTrustStore, SessionManager } from "@earendil-works/pi-coding-agent";
import { createConversation } from "../conversation";
import * as piSession from "../../sessions/session";
import { cleanupFixtures, fixture } from "../../test-fixture";

afterEach(cleanupFixtures);

it.each(["ready", "cancelled", "failed"] as const)(
  "shares an in-flight startup and its %s result",
  async (outcome) => {
    const { root, cwd, agentDir } = await fixture();
    new ProjectTrustStore(agentDir).set(cwd, true);
    const manager = SessionManager.create(cwd, join(root, "sessions"));
    const entered = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    const original = piSession.startPiSession;
    const start = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
      entered.resolve();
      await gate.promise;
      if (outcome === "failed") throw new Error("Fixture startup failed");
      if (outcome === "cancelled") return undefined;
      return original(options);
    });
    const conversation = createConversation(
      () => {},
      () => {},
    );
    let first: Promise<boolean> | undefined;
    try {
      first = conversation.open(manager);
      void first.catch(() => {});
      await entered.promise;
      const second = conversation.open(manager);
      let settled = false;
      const observed = second.then(
        () => {
          settled = true;
        },
        () => {
          settled = true;
        },
      );
      await Promise.resolve();
      expect(settled).toBe(false);
      expect(start).toHaveBeenCalledTimes(1);
      gate.resolve();
      if (outcome === "failed") {
        await rejects(first, /Fixture startup failed/);
        await rejects(second, /Fixture startup failed/);
      } else {
        expect(await first).toBe(outcome === "ready");
        expect(await second).toBe(outcome === "ready");
      }
      await observed;
    } finally {
      gate.resolve();
      await first?.catch(() => {});
      start.mockRestore();
      await conversation.close();
    }
  },
);

it("starts a destination in the background without stealing a later selection", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const source = SessionManager.create(cwd, join(root, "sessions"));
  const destination = SessionManager.create(cwd, join(root, "sessions"));
  const other = SessionManager.create(cwd, join(root, "sessions"));
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const original = piSession.startPiSession;
  const start = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
    if (options.sessionManager === destination) await gate;
    return original(options);
  });
  const conversation = createConversation(
    () => {},
    () => {},
  );
  try {
    expect(await conversation.open(source)).toBe(true);
    const opening = conversation.open(
      destination,
      { type: "session_start", reason: "fork", previousSessionFile: source.getSessionFile() },
      {
        background: true,
        initialSelection: {
          provider: "anthropic",
          modelId: "claude-haiku-4-5",
          thinkingLevel: "high",
        },
      },
    );
    expect(conversation.snapshot().session?.sessionId).toBe(source.getSessionId());
    expect(await conversation.open(other)).toBe(true);
    release();
    expect(await opening).toBe(true);
    expect(conversation.snapshot().session?.sessionId).toBe(other.getSessionId());
    expect(conversation.hasRetained(source.getSessionId())).toBe(true);
    expect(conversation.hasRetained(destination.getSessionId())).toBe(true);
    expect(await conversation.open(destination)).toBe(true);
    expect(conversation.snapshot().session?.model?.id).toBe("claude-haiku-4-5");
    expect(conversation.snapshot().session?.thinkingLevel).toBe("high");
  } finally {
    release();
    start.mockRestore();
    await conversation.close();
  }
});

it("leaves the source selected when destination restoration fails", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const source = SessionManager.create(cwd, join(root, "sessions"));
  const destination = SessionManager.create(cwd, join(root, "sessions"));
  const conversation = createConversation(
    () => {},
    () => {},
  );
  try {
    expect(await conversation.open(source)).toBe(true);
    await rejects(
      conversation.open(destination, undefined, {
        background: true,
        initialSelection: { provider: "anthropic", modelId: "missing", thinkingLevel: "off" },
      }),
      /Cannot restore model/,
    );
    expect(conversation.snapshot().session?.sessionId).toBe(source.getSessionId());
    expect(conversation.hasRetained(source.getSessionId())).toBe(true);
    expect(conversation.hasRetained(destination.getSessionId())).toBe(false);
  } finally {
    await conversation.close();
  }
});

it("routes a background startup question and removes a canceled destination", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const otherCwd = join(root, "untrusted-project");
  await mkdir(join(otherCwd, ".pi", "extensions"), { recursive: true });
  await writeFile(join(otherCwd, ".pi", "extensions", "test.js"), "export default () => {};");
  const source = SessionManager.create(cwd, join(root, "sessions"));
  const destination = SessionManager.create(otherCwd, join(root, "sessions"));
  let arrived!: () => void;
  const questionArrived = new Promise<void>((resolve) => (arrived = resolve));
  const conversation = createConversation(
    (event) => {
      if (event.type === "conversation-state" && event.background?.some((item) => item.waiting))
        arrived();
    },
    () => {},
  );
  try {
    expect(await conversation.open(source)).toBe(true);
    const opening = conversation.open(destination, undefined, { background: true });
    await questionArrived;
    expect(conversation.snapshot().session?.sessionId).toBe(source.getSessionId());
    const request = conversation
      .snapshot()
      .background?.find((item) => item.sessionId === destination.getSessionId())?.inputs[0];
    if (!request) throw new Error("Missing background trust question");
    conversation.respond({ sessionId: request.sessionId, id: request.id, value: null });
    expect(await opening).toBe(false);
    expect(conversation.snapshot().session?.sessionId).toBe(source.getSessionId());
    expect(conversation.hasRetained(destination.getSessionId())).toBe(false);
  } finally {
    await conversation.close();
  }
});

it("does not start a prepared destination after Quit is requested", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const source = SessionManager.create(cwd, join(root, "sessions"));
  const destination = SessionManager.create(cwd, join(root, "sessions"));
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const conversation = createConversation(
    () => {},
    () => {},
  );
  try {
    expect(await conversation.open(source)).toBe(true);
    const opening = conversation.open(destination, undefined, {
      background: true,
      prepareDestination: () => gate,
    });
    conversation.prepareQuit();
    release();
    await rejects(opening, /preparing to quit/);
    expect(conversation.hasRetained(destination.getSessionId())).toBe(false);
    expect(conversation.snapshot().session?.sessionId).toBe(source.getSessionId());
    conversation.cancelQuit();
  } finally {
    release();
    await conversation.close();
  }
});
