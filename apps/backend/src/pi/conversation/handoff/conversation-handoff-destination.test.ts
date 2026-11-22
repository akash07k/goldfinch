import { afterEach, expect, it } from "bun:test";
import { rejects } from "node:assert/strict";
import { join } from "node:path";
import { ProjectTrustStore, SessionManager } from "@earendil-works/pi-coding-agent";
import { createConversation } from "../conversation";
import { cleanupFixtures, fixture } from "../../test-fixture";

afterEach(cleanupFixtures);

it("prepares an unsent handoff in the background with the chosen continuation model", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const source = SessionManager.create(cwd, join(root, "sessions"));
  source.appendMessage({ role: "user", content: "Original", timestamp: 1 });
  const other = SessionManager.create(cwd, join(root, "sessions"));
  const conversation = createConversation(
    () => {},
    () => {},
  );
  try {
    expect(await conversation.open(source)).toBe(true);
    expect(await conversation.open(other)).toBe(true);
    const selection = {
      provider: "anthropic",
      modelId: "claude-haiku-4-5",
      thinkingLevel: "high" as const,
    };
    const result = await conversation.startHandoffDestination(
      source.getSessionId(),
      selection,
      async () => {},
      async () => {},
    );
    if (result.status !== "created") throw new Error("Destination was canceled");
    expect(conversation.snapshot().session?.sessionId).toBe(other.getSessionId());
    const retained = conversation.retainedManager(cwd, result.sessionFile);
    if (!retained) throw new Error("Missing retained handoff destination");
    expect(retained.getSessionId()).toBe(result.sessionId);
    expect(await conversation.open(retained)).toBe(true);
    expect(conversation.snapshot().session?.model?.id).toBe(selection.modelId);
    expect(conversation.snapshot().session?.thinkingLevel).toBe(selection.thinkingLevel);
  } finally {
    await conversation.close();
  }
});

it("reports an unavailable continuation model without switching the source", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const source = SessionManager.create(cwd, join(root, "sessions"));
  const conversation = createConversation(
    () => {},
    () => {},
  );
  try {
    expect(await conversation.open(source)).toBe(true);
    await rejects(
      conversation.startHandoffDestination(
        source.getSessionId(),
        { provider: "anthropic", modelId: "missing", thinkingLevel: "off" },
        async () => {},
        async () => {},
      ),
      /Cannot restore model/,
    );
    expect(conversation.snapshot().session?.sessionId).toBe(source.getSessionId());
  } finally {
    await conversation.close();
  }
});

it("keeps destination registration in the source operation until it settles", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const source = SessionManager.create(cwd, join(root, "sessions"));
  const conversation = createConversation(
    () => {},
    () => {},
  );
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  try {
    expect(await conversation.open(source)).toBe(true);
    const pending = conversation.startHandoffDestination(
      source.getSessionId(),
      { provider: "anthropic", modelId: "claude-haiku-4-5", thinkingLevel: "off" },
      async () => {},
      async () => {
        entered.resolve();
        await release.promise;
      },
    );
    await entered.promise;
    expect(conversation.prepareQuit()).toEqual([
      expect.objectContaining({ sessionId: source.getSessionId() }),
    ]);
    conversation.cancelQuit();
    release.resolve();
    const result = await pending;
    expect(result.status).toBe("created");
    if (result.status !== "created") throw new Error("Destination was canceled");
    expect(conversation.retainedManager(cwd, result.sessionFile)?.getSessionId()).toBe(
      result.sessionId,
    );
  } finally {
    release.resolve();
    await conversation.close();
  }
});
