import { afterEach, expect, it, spyOn } from "bun:test";
import { rejects } from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { ProjectTrustStore, SessionManager } from "@earendil-works/pi-coding-agent";
import { createConversation } from "../conversation";
import * as piSession from "../../sessions/session";
import { cleanupFixtures, fixture } from "../../test-fixture";

afterEach(cleanupFixtures);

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

it.each(["preparation failure", "startup cancellation"])(
  "reports and preserves a fork destination after %s",
  async (failure) => {
    const { root, cwd, agentDir } = await fixture();
    new ProjectTrustStore(agentDir).set(cwd, true);
    const source = SessionManager.create(cwd, join(root, "sessions"));
    source.appendMessage({ role: "user", content: "Earlier", timestamp: 1 });
    const target = source.appendMessage({ role: "user", content: "Restore me", timestamp: 2 });
    const conversation = createConversation(
      () => {},
      () => {},
    );
    let destinationFile: string | undefined;
    const start = spyOn(piSession, "startPiSession");
    try {
      expect(await conversation.open(source)).toBe(true);
      if (failure === "startup cancellation") start.mockResolvedValue(undefined);
      await rejects(
        conversation.startBranch(
          {
            sessionId: source.getSessionId(),
            kind: "fork",
            targetId: target,
            expectedLeafId: source.getLeafId(),
          },
          async (manager) => {
            destinationFile = manager.getSessionFile();
            if (failure === "preparation failure") throw new Error("Cannot prepare destination.");
          },
        ),
        (error: unknown) => {
          expect(error).toBeInstanceOf(Error);
          if (!(error instanceof Error) || !destinationFile) return false;
          expect(error.message).toContain(
            failure === "preparation failure"
              ? "Cannot prepare destination."
              : "startup was canceled",
          );
          expect(error.message).toContain(destinationFile);
          expect(error.message).toContain("may not be ready to use");
          expect(error.message).toContain("Fork text may not have been restored");
          return true;
        },
      );
      if (!destinationFile) throw new Error("Missing destination path");
      expect(existsSync(destinationFile)).toBe(true);
      expect(conversation.snapshot().session?.sessionId).toBe(source.getSessionId());
    } finally {
      start.mockRestore();
      await conversation.close();
    }
  },
);
