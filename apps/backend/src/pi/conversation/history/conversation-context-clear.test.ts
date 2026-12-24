import { afterEach, expect, it, spyOn } from "bun:test";
import { rejects } from "node:assert/strict";
import { join } from "node:path";
import {
  type AgentSession,
  ProjectTrustStore,
  SessionManager,
} from "@earendil-works/pi-coding-agent";
import { conversationRoutes } from "../../../server/conversation/conversation-routes";
import { createConversation } from "../conversation";
import * as piSession from "../../sessions/session";
import { cleanupFixtures, fixture, loadFaux } from "../../test-fixture";

afterEach(cleanupFixtures);

it("clears the context in the same session, keeps the old messages, and survives reopening", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const manager = SessionManager.create(cwd, join(root, "clear-sessions"));
  const { fauxAssistantMessage } = await loadFaux();
  manager.appendMessage({ role: "user", content: "Earlier question", timestamp: 1 });
  manager.appendMessage(fauxAssistantMessage("Earlier answer"));
  manager.appendSessionInfo("Named session");
  const original = piSession.startPiSession;
  let session: AgentSession | undefined;
  const start = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
    const result = await original(options);
    session = result?.session;
    return result;
  });
  const conversation = createConversation(
    () => {},
    () => {},
  );
  const app = conversationRoutes(conversation, () => {});
  const clear = () =>
    app.request("/clear", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId: manager.getSessionId() }),
    });
  try {
    expect(await conversation.open(manager)).toBe(true);
    if (!session) throw new Error("Missing session");
    const oldLeaf = manager.getLeafId();
    await session.followUp("Queued");
    expect((await clear()).status).toBe(409);
    expect(manager.getLeafId()).toBe(oldLeaf);
    session.clearQueue();
    const model = conversation.snapshot().session?.model;
    const thinkingLevel = session.thinkingLevel;

    expect((await clear()).status).toBe(200);

    expect(session.messages).toEqual([]);
    const snapshot = conversation.snapshot().session;
    expect(snapshot?.sessionId).toBe(manager.getSessionId());
    expect(snapshot?.name).toBe("Named session");
    expect(JSON.stringify(snapshot?.entries)).not.toContain("Earlier");
    expect(snapshot?.model).toEqual(model);
    expect(session.thinkingLevel).toBe(thinkingLevel);
    const history = conversation.history(manager.getSessionId());
    const current = history.entries.find((entry) => entry.id === history.leafId);
    expect(current?.label).toBe("Context cleared");
    expect(current?.searchText).toContain("Context cleared");
    expect(current?.filters).toContain("default");
    expect(history.entries.some((entry) => entry.id === oldLeaf)).toBe(true);
    const reopened = SessionManager.open(manager.getSessionFile()!, undefined, cwd);
    expect(reopened.getLeafId()).toBe(manager.getLeafId());
    expect(reopened.getBranch().some((entry) => entry.type === "message")).toBe(false);
    const repeated = await clear();
    expect(repeated.status).toBe(409);
    expect(await repeated.text()).toContain("There is nothing to clear.");
    await rejects(
      conversation.startBranch(
        { sessionId: manager.getSessionId(), kind: "clone" },
        async () => {},
      ),
      /no history to clone/i,
    );
  } finally {
    session?.clearQueue();
    await conversation.close();
    start.mockRestore();
  }
});
