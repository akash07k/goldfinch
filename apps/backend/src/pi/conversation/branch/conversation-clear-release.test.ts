import { afterEach, expect, it, spyOn } from "bun:test";
import { rejects } from "node:assert/strict";
import { join } from "node:path";
import { ProjectTrustStore, SessionManager } from "@earendil-works/pi-coding-agent";
import { createConversation } from "../conversation";
import * as piSession from "../../sessions/session";
import { cleanupFixtures, fixture, loadFaux } from "../../test-fixture";

afterEach(cleanupFixtures);

it("keeps a source open if it starts work after the clear destination is ready", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const source = SessionManager.create(cwd, join(root, "sessions"));
  const { fauxProvider, fauxAssistantMessage } = await loadFaux();
  const provider = fauxProvider({ tokensPerSecond: 5, tokenSize: { min: 1, max: 1 } });
  provider.setResponses([fauxAssistantMessage("A response that is still in progress")]);
  const original = piSession.startPiSession;
  const start = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
    const result = await original(options);
    if (result) result.session.agent.streamFunction = provider.provider.streamSimple;
    return result;
  });
  const streaming = Promise.withResolvers<void>();
  const conversation = createConversation(
    (event) => {
      if (event.type === "conversation-event" && event.event.type === "message_update")
        streaming.resolve();
    },
    () => {},
  );
  try {
    expect(await conversation.open(source)).toBe(true);
    const result = await conversation.startBranch(
      { sessionId: source.getSessionId(), kind: "clear" },
      async () => {},
    );
    if (result.status !== "created") throw new Error("Clear was unexpectedly canceled");
    const destination = conversation.retainedManager(cwd, result.sessionFile);
    if (!destination) throw new Error("Missing session");
    expect(await conversation.open(destination)).toBe(true);
    const prompt = conversation.prompt(source.getSessionId(), "New work");
    await streaming.promise;
    await rejects(
      conversation.releaseClearedSession(source.getSessionId(), result.sessionId),
      /active or queued work/i,
    );
    expect(conversation.snapshot(source.getSessionId()).session?.status).toBe("ready");
    await Promise.all([conversation.stop(source.getSessionId()), prompt]);
  } finally {
    await conversation.close();
    start.mockRestore();
  }
});
