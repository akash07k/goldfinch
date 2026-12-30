import { expect, it, spyOn } from "bun:test";
import { createConversation } from "../../pi/conversation/conversation";
import { conversationRoutes } from "./conversation-routes";

it("validates transcript page requests and reports stale cursors", async () => {
  const errors: Error[] = [];
  const conversation = createConversation(
    () => {},
    (error) => errors.push(error),
  );
  const entry = {
    type: "message" as const,
    id: "entry",
    parentId: null,
    timestamp: "2026-01-01T00:00:00.000Z",
    message: { role: "user" as const, content: "Hello", timestamp: 0 },
  };
  const page = spyOn(conversation, "transcriptPage").mockImplementation((session, anchor, end) => {
    if (end === "stale") throw new Error("Transcript history changed.");
    expect(session).toBe("session");
    return { anchor, entries: [{ id: "entry", entry }], before: "previous" };
  });

  const routes = conversationRoutes(conversation, (error) => errors.push(error));
  const post = (body: unknown) =>
    routes.request("/transcript-page", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  try {
    const body = { sessionId: "session", anchor: "anchor", end: "end", limit: 3 };
    const result = await post(body);
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({
      anchor: "anchor",
      entries: [{ id: "entry", entry }],
      before: "previous",
    });
    expect(page).toHaveBeenCalledWith("session", "anchor", "end", 3, false);
    expect((await post({ ...body, direction: "newer" })).status).toBe(200);
    expect(page).toHaveBeenCalledWith("session", "anchor", "end", 3, true);
    expect((await post({ ...body, limit: 0 })).status).toBe(400);
    const stale = await post({ ...body, end: "stale" });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toEqual({
      error: { code: "transcript-page-failed", message: "Transcript history changed." },
    });
  } finally {
    page.mockRestore();
    await conversation.close();
  }
});
