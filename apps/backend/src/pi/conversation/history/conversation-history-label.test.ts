import { afterEach, expect, it } from "bun:test";
import { join } from "node:path";
import { ProjectTrustStore, SessionManager } from "@earendil-works/pi-coding-agent";
import { validateSessionHistory } from "contracts";
import { conversationRoutes } from "../../../server/conversation/conversation-routes";
import { createConversation } from "../conversation";
import { cleanupFixtures, fixture } from "../../test-fixture";

afterEach(cleanupFixtures);

it("adds, edits, and removes persisted labels and rejects stale history", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const manager = SessionManager.create(cwd, join(root, "sessions"));
  const targetId = manager.appendMessage({ role: "user", content: "Question", timestamp: 1 });
  const notices: unknown[] = [];
  const conversation = createConversation(
    (event) => {
      if (event.type === "conversation-notice") notices.push(event);
    },
    () => {},
  );
  const app = conversationRoutes(conversation, () => {});
  const setLabel = (label: string | null, expectedLeafId: string | null, target = targetId) =>
    app.request("/history/label", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        sessionId: manager.getSessionId(),
        targetId: target,
        expectedLeafId,
        label,
      }),
    });
  try {
    expect(await conversation.open(manager)).toBe(true);
    const initial = manager.getLeafId();
    expect((await setLabel("bad", null)).status).toBe(409);
    expect((await setLabel("bad", initial, "missing")).status).toBe(409);
    const created = await setLabel("  milestone  ", initial);
    expect(created.status).toBe(200);
    let history = validateSessionHistory(await created.json());
    expect(history.entries.find((entry) => entry.id === targetId)?.bookmark).toBe("milestone");
    expect(SessionManager.open(manager.getSessionFile()!, undefined, cwd).getLabel(targetId)).toBe(
      "milestone",
    );
    expect((await setLabel("stale", initial)).status).toBe(409);
    const edited = await setLabel("revised", history.leafId);
    history = validateSessionHistory(await edited.json());
    expect(history.entries.find((entry) => entry.id === targetId)?.bookmark).toBe("revised");
    const removed = await setLabel(null, history.leafId);
    history = validateSessionHistory(await removed.json());
    expect(history.entries.find((entry) => entry.id === targetId)?.bookmark).toBeUndefined();
    expect(
      SessionManager.open(manager.getSessionFile()!, undefined, cwd).getLabel(targetId),
    ).toBeUndefined();
    expect(notices).toEqual(
      Array.from({ length: 3 }, () => ({
        type: "conversation-notice",
        sessionId: manager.getSessionId(),
        message: "A conversation history label changed.",
        level: "info",
      })),
    );
  } finally {
    await conversation.close();
  }
});

it("reports when a history label cannot be persisted", async () => {
  const { cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const manager = SessionManager.inMemory(cwd);
  const targetId = manager.appendThinkingLevelChange("high");
  const conversation = createConversation(
    () => {},
    () => {},
  );
  try {
    expect(await conversation.open(manager)).toBe(true);
    expect(() =>
      conversation.labelHistory({
        sessionId: manager.getSessionId(),
        targetId,
        expectedLeafId: manager.getLeafId(),
        label: "bookmark",
      }),
    ).toThrow("not saved yet");
    expect(manager.getLabel(targetId)).toBeUndefined();
  } finally {
    await conversation.close();
  }
});
