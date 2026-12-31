import { afterEach, expect, it } from "bun:test";
import { join } from "node:path";
import { ProjectTrustStore, SessionManager } from "@earendil-works/pi-coding-agent";
import { createConversation } from "../conversation";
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
