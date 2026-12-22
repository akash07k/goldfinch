import { afterEach, expect, it, spyOn } from "bun:test";
import { rejects } from "node:assert/strict";
import { existsSync } from "node:fs";
import { unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type AgentSession,
  ProjectTrustStore,
  SessionManager,
} from "@earendil-works/pi-coding-agent";
import { createConversation } from "../conversation";
import { createSessionDeletion } from "./conversation-deletion";
import * as piSession from "../../sessions/session";
import { cleanupFixtures, fixture } from "../../test-fixture";
import { waitFor } from "../../../test-support/wait";

afterEach(cleanupFixtures);

it("keeps a confirmed cleanup reserved and prevents concurrent deletion or cleanup", () => {
  const deletion = createSessionDeletion(
    new Map(),
    () => {},
    () => {},
    () => {},
    () => false,
    () => {},
  );
  const file = "C:\\sessions\\one.jsonl";
  const token = deletion.prepareDeletion(file, "one");
  deletion.claimDeletion(token, file, "one");
  deletion.beginDeletionCleanup(token);
  expect(() => deletion.beginDeletionCleanup(token)).toThrow(/already in progress/i);
  expect(() => deletion.checkClaimedDeletion(token, file, "one")).toThrow(/invalid/i);
  deletion.deletionCleanupFailed(token, "Cleanup failed");
  expect(deletion.deletionStatus(token)).toMatchObject({ status: "cleanup-failed" });
  expect(() => deletion.dismissDeletion(token)).toThrow(/invalid/i);
  deletion.beginDeletionCleanup(token);
  expect(deletion.deletionStatus(token).status).toBe("cleaning");
  deletion.finishDeletion(token);
});

async function setup(fail: boolean) {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const target = SessionManager.create(cwd, join(root, "target"));
  const other = SessionManager.create(cwd, join(root, "other"));
  target.appendMessage({ role: "user", content: "Target history", timestamp: Date.now() });
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const closed = Promise.withResolvers<void>();
  const notice = Promise.withResolvers<string>();
  const state = { entered, release, fail, calls: 0, target: target.getSessionId() };
  Reflect.set(globalThis, "__goldfinchDeletionFixture", state);
  await writeFile(
    join(cwd, ".pi", "extensions", "fixture.js"),
    `export default (pi) => pi.on("session_shutdown", async (_event, ctx) => {
      const state = globalThis.__goldfinchDeletionFixture;
      if (ctx.sessionManager.getSessionId() !== state.target) return;
      state.calls++;
      state.entered.resolve();
      await state.release.promise;
      if (state.fail) throw new Error("Shutdown fixture failed");
    });`,
  );
  const conversation = createConversation(
    (event) => {
      if (
        event.type === "conversation-state" &&
        (event.session?.sessionId === state.target
          ? event.session.status === "closed"
          : event.background?.some(
              (session) => session.sessionId === state.target && session.status === "closed",
            ))
      )
        closed.resolve();
      if (event.type === "conversation-notice" && event.level === "error")
        notice.resolve(event.message);
    },
    (error) => {
      throw error;
    },
  );
  return { target, other, entered, release, closed, notice, state, conversation };
}

it("keeps a dismissed shutdown reserved until it settles, then permits reopening", async () => {
  const f = await setup(false);
  try {
    expect(await f.conversation.open(f.target)).toBe(true);
    const file = f.target.getSessionFile()!;
    const token = f.conversation.prepareDeletion(file, f.target.getSessionId());
    await f.entered.promise;
    expect(f.conversation.deletionStatus(token)).toEqual({ status: "pending" });
    expect(f.conversation.snapshot().session).toMatchObject({
      activity: "stopping",
      canSend: false,
    });
    expect(() => f.conversation.finishDeletion(token)).toThrow(/deletion/i);
    expect(() => f.conversation.forgetDeleted(token)).toThrow(/deletion/i);
    f.conversation.dismissDeletion(token);
    expect(() => f.conversation.deletionStatus(token)).toThrow(/deletion/i);
    expect(() => f.conversation.open(f.target)).toThrow(/deletion/i);
    expect(await f.conversation.open(f.other)).toBe(true);
    f.release.resolve();
    await f.closed.promise;
    expect(f.state.calls).toBe(1);
    expect(existsSync(file)).toBe(true);
    expect(f.conversation.snapshot().session?.sessionId).toBe(f.other.getSessionId());
    expect(await f.conversation.open(f.target)).toBe(true);
    expect(f.conversation.snapshot().session?.status).toBe("ready");
  } finally {
    f.release.resolve();
    await f.conversation.close();
    Reflect.deleteProperty(globalThis, "__goldfinchDeletionFixture");
  }
});

it("blocks deletion and reports a shutdown failure after dismissal", async () => {
  const f = await setup(true);
  try {
    expect(await f.conversation.open(f.target)).toBe(true);
    const file = f.target.getSessionFile()!;
    const token = f.conversation.prepareDeletion(file, f.target.getSessionId());
    await f.entered.promise;
    f.conversation.dismissDeletion(token);
    f.release.resolve();
    expect(await f.notice.promise).toContain("Shutdown fixture failed");
    expect(f.conversation.snapshot().session?.status).toBe("closed");
    expect(existsSync(file)).toBe(true);
    expect(() => f.conversation.finishDeletion(token)).toThrow(/deletion/i);
    expect(() => f.conversation.forgetDeleted(token)).toThrow(/deletion/i);
    expect(await f.conversation.open(f.target)).toBe(true);
  } finally {
    f.release.resolve();
    await f.conversation.close();
    Reflect.deleteProperty(globalThis, "__goldfinchDeletionFixture");
  }
});

it("keeps callback-reported shutdown errors from becoming a ready deletion", async () => {
  const f = await setup(true);
  try {
    expect(await f.conversation.open(f.target)).toBe(true);
    const file = f.target.getSessionFile()!;
    const token = f.conversation.prepareDeletion(file, f.target.getSessionId());
    await f.entered.promise;
    f.release.resolve();
    await f.closed.promise;
    expect(f.conversation.deletionStatus(token)).toMatchObject({
      status: "failed",
      message: expect.stringContaining("Shutdown fixture failed"),
    });
    expect(() => f.conversation.finishDeletion(token)).toThrow(/deletion/i);
    expect(existsSync(file)).toBe(true);
    f.conversation.dismissDeletion(token);
    const retry = f.conversation.prepareDeletion(file, f.target.getSessionId());
    await Promise.resolve();
    expect(f.conversation.deletionStatus(retry).status).toBe("failed");
    f.conversation.dismissDeletion(retry);
    expect(await f.conversation.open(f.target)).toBe(true);
  } finally {
    f.release.resolve();
    await f.conversation.close();
    Reflect.deleteProperty(globalThis, "__goldfinchDeletionFixture");
  }
});

it("blocks reopening after an uncertain release failure", async () => {
  const f = await setup(false);
  let session: AgentSession | undefined;
  const start = piSession.startPiSession;
  const spy = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
    const result = await start(options);
    session = result?.session;
    return result;
  });
  try {
    expect(await f.conversation.open(f.target)).toBe(true);
    if (!session) throw new Error("Missing session");
    spyOn(session, "abort").mockRejectedValue(new Error("Cannot stop"));
    const token = f.conversation.prepareDeletion(
      f.target.getSessionFile()!,
      f.target.getSessionId(),
    );
    await waitFor(
      () => f.conversation.deletionStatus(token).status !== "pending",
      "the deletion to be prepared",
    );
    expect(f.conversation.deletionStatus(token)).toMatchObject({
      status: "failed",
      message: expect.stringContaining("Cannot stop"),
    });
    f.conversation.dismissDeletion(token);
    expect(() => f.conversation.open(f.target)).toThrow(/safely released/i);
    expect(await f.conversation.open(f.other)).toBe(true);
  } finally {
    f.release.resolve();
    await rejects(f.conversation.close(), /Cannot stop/);
    spy.mockRestore();
    Reflect.deleteProperty(globalThis, "__goldfinchDeletionFixture");
  }
});

it("keeps unacknowledged queue recalls out of session deletion", async () => {
  const f = await setup(false);
  let session: AgentSession | undefined;
  const start = piSession.startPiSession;
  const spy = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
    const result = await start(options);
    session = result?.session;
    return result;
  });
  try {
    expect(await f.conversation.open(f.target)).toBe(true);
    if (!session) throw new Error("Missing session");
    spyOn(session, "getSteeringMessages").mockReturnValue(["Recalled text"]);
    const file = f.target.getSessionFile()!;
    const id = f.target.getSessionId();
    expect(f.conversation.recallQueues(id)).toBe(1);
    const receipt = f.conversation.snapshot().session?.recalls?.[0];
    if (!receipt) throw new Error("Missing recall");
    expect(() => f.conversation.prepareDeletion(file, id)).toThrow(/recall/i);
    expect(f.conversation.claimRecall(id, receipt.id, null, false, () => true)).toBe("claimed");
    f.conversation.acknowledgeRecall(id, receipt.id);
    const token = f.conversation.prepareDeletion(file, id);
    await f.entered.promise;
    expect(() => f.conversation.recallQueues(id)).toThrow(/deletion/i);
    f.conversation.dismissDeletion(token);
    f.release.resolve();
    await f.closed.promise;
    expect(existsSync(file)).toBe(true);
  } finally {
    f.release.resolve();
    await f.conversation.close();
    spy.mockRestore();
    Reflect.deleteProperty(globalThis, "__goldfinchDeletionFixture");
  }
});

it("rechecks recalls that settle after deletion preparation", () => {
  let pendingRecall = false;
  const deletion = createSessionDeletion(
    new Map(),
    () => {},
    () => {},
    () => {},
    () => pendingRecall,
    () => {},
  );
  const token = deletion.prepareDeletion("session.jsonl", "session");
  deletion.claimDeletion(token, "session.jsonl", "session");
  pendingRecall = true;
  expect(() => deletion.checkClaimedDeletion(token, "session.jsonl", "session")).toThrow(/recall/i);
});

it("blocks deletion while extension editor updates are unresolved", () => {
  let pending = true;
  const deletion = createSessionDeletion(
    new Map(),
    () => {},
    () => {},
    () => {},
    () => false,
    () => {
      if (pending) throw new Error("Pending extension editor updates");
    },
  );
  expect(() => deletion.prepareDeletion("session.jsonl", "session")).toThrow(/editor updates/i);
  pending = false;
  const token = deletion.prepareDeletion("session.jsonl", "session");
  deletion.claimDeletion(token, "session.jsonl", "session");
  pending = true;
  expect(() => deletion.checkClaimedDeletion(token, "session.jsonl", "session")).toThrow(
    /editor updates/i,
  );
});

it.each(["selected", "background"] as const)(
  "forgets a confirmed deleted %s session without selecting another",
  async (position) => {
    const f = await setup(false);
    try {
      expect(await f.conversation.open(f.target)).toBe(true);
      if (position === "background") expect(await f.conversation.open(f.other)).toBe(true);
      const file = f.target.getSessionFile()!;
      const token = f.conversation.prepareDeletion(file, f.target.getSessionId());
      await f.entered.promise;
      f.release.resolve();
      await f.closed.promise;
      expect(() => f.conversation.claimDeletion(token, file, "different-session")).toThrow(
        /identity/i,
      );
      f.conversation.prepareQuit();
      expect(() => f.conversation.claimDeletion(token, file, f.target.getSessionId())).toThrow(
        /quit/i,
      );
      f.conversation.cancelQuit();
      f.conversation.claimDeletion(token, file, f.target.getSessionId());
      expect(f.conversation.deletionStatus(token)).toEqual({ status: "executing" });
      expect(() => f.conversation.claimDeletion(token, file, f.target.getSessionId())).toThrow(
        /deletion/i,
      );
      expect(() => f.conversation.dismissDeletion(token)).toThrow(/deletion/i);
      expect(() => f.conversation.forgetDeleted(token)).toThrow(/exists/i);
      expect(f.conversation.hasRetained(f.target.getSessionId())).toBe(true);
      await unlink(file);
      f.conversation.forgetDeleted(token);
      expect(f.conversation.hasRetained(f.target.getSessionId())).toBe(false);
      expect(f.conversation.snapshot().session?.sessionId ?? null).toBe(
        position === "selected" ? null : f.other.getSessionId(),
      );
      f.conversation.finishDeletion(token);
    } finally {
      f.release.resolve();
      await f.conversation.close();
      Reflect.deleteProperty(globalThis, "__goldfinchDeletionFixture");
    }
  },
);
