import { afterEach, expect, it } from "bun:test";
import { ProjectTrustStore } from "@earendil-works/pi-coding-agent";
import { validateSessionHistory } from "contracts";
import { conversationRoutes } from "../../../server/conversation/conversation-routes";
import { createConversation } from "../conversation";
import { cleanupFixtures, fixture, loadFaux } from "../../test-fixture";

afterEach(cleanupFixtures);

it("describes tool results and failed replies, and returns an entry's full text", async () => {
  const { cwd, agentDir, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const { fauxAssistantMessage } = await loadFaux();
  const long = `First line\n${"word ".repeat(60)}`;
  const user = manager.appendMessage({ role: "user", content: long, timestamp: 1 });
  manager.appendMessage(
    fauxAssistantMessage([
      { type: "toolCall", id: "call-1", name: "read", arguments: { path: "src/main.ts" } },
    ]),
  );
  const result = manager.appendMessage({
    role: "toolResult",
    toolCallId: "call-1",
    toolName: "read",
    content: [{ type: "text", text: "file contents" }],
    isError: false,
    timestamp: 2,
  });
  const stopped = manager.appendMessage(fauxAssistantMessage([], { stopReason: "aborted" }));
  const failed = manager.appendMessage(
    fauxAssistantMessage([], { stopReason: "error", errorMessage: "Overloaded" }),
  );
  const conversation = createConversation(
    () => {},
    () => {},
  );
  const app = conversationRoutes(conversation, () => {});
  const text = async (targetId: string) => {
    const response = await app.request("/history/text", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId: manager.getSessionId(), targetId }),
    });
    return { status: response.status, body: await response.json() };
  };
  try {
    expect(await conversation.open(manager)).toBe(true);
    const history = validateSessionHistory(conversation.history(manager.getSessionId()));
    const entry = (id: string) => history.entries.find((item) => item.id === id);
    expect(entry(result)?.label).toBe("read: src/main.ts");
    expect(entry(result)?.searchText).toContain("read src/main.ts");
    expect(entry(stopped)?.label).toBe("assistant: (stopped)");
    expect(entry(failed)?.label).toBe("assistant: Error: Overloaded");
    expect(entry(failed)?.searchText).toContain("Overloaded");
    expect((await text(user)).body).toEqual({ sessionId: manager.getSessionId(), text: long });
    expect((await text(failed)).body).toEqual({
      sessionId: manager.getSessionId(),
      text: "Overloaded",
    });
    expect((await text("missing")).status).toBe(409);
  } finally {
    await conversation.close();
  }
});
