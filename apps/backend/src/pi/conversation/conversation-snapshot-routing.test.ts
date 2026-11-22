import { afterEach, expect, it } from "bun:test";
import { join } from "node:path";
import { ProjectTrustStore, SessionManager } from "@earendil-works/pi-coding-agent";
import { createConversation } from "./conversation";
import { cleanupFixtures, fixture } from "../test-fixture";

afterEach(cleanupFixtures);

it("returns the full snapshot for a retained conversation without changing the current selection", async () => {
  const { cwd, agentDir, root } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const first = SessionManager.create(cwd, join(root, "sessions"));
  const second = SessionManager.create(cwd, join(root, "sessions"));
  const errors: Error[] = [];
  const conversation = createConversation(
    () => {},
    (error) => errors.push(error),
  );
  try {
    expect(await conversation.open(first)).toBe(true);
    expect(await conversation.open(second)).toBe(true);

    const firstView = conversation.snapshot(first.getSessionId());
    expect(firstView.session?.sessionId).toBe(first.getSessionId());
    expect(firstView.background?.map((entry) => entry.sessionId)).toContain(second.getSessionId());
    expect(conversation.snapshot().session?.sessionId).toBe(second.getSessionId());
    expect(() => conversation.snapshot("unknown-session")).toThrow(
      "The conversation is no longer open.",
    );
    expect(errors).toEqual([]);
  } finally {
    await conversation.close();
  }
});

it("routes model and thinking operations to a retained conversation", async () => {
  const { cwd, agentDir, root } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const first = SessionManager.create(cwd, join(root, "first"));
  const second = SessionManager.create(cwd, join(root, "second"));
  const errors: Error[] = [];
  const conversation = createConversation(
    () => {},
    (error) => errors.push(error),
  );
  try {
    expect(await conversation.open(first)).toBe(true);
    expect(await conversation.open(second)).toBe(true);
    const secondBefore = conversation.snapshot().session;
    const available = await conversation.catalog(first.getSessionId());
    expect(available.all.length).toBeGreaterThan(0);
    const firstModel = available.all[0]!;
    await conversation.selectModel({
      sessionId: first.getSessionId(),
      provider: firstModel.provider,
      id: firstModel.id,
    });
    const thinking = conversation.selectThinking({ sessionId: first.getSessionId(), level: "off" });
    const firstAfter = conversation.snapshot(first.getSessionId()).session;
    expect(firstAfter?.model?.id).toBe(firstModel.id);
    expect(firstAfter?.thinkingLevel).toBe(thinking.level);
    expect(conversation.snapshot().session?.model).toEqual(secondBefore?.model);
    expect(conversation.snapshot().session?.thinkingLevel).toBe(secondBefore?.thinkingLevel);
    expect(errors).toEqual([]);
  } finally {
    await conversation.close();
  }
});
