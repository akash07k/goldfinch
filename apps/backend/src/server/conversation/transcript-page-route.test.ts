import { afterEach, expect, it, spyOn } from "bun:test";
import { ProjectTrustStore } from "@earendil-works/pi-coding-agent";
import { validateTranscriptPageResult } from "contracts";
import { createConversation } from "../../pi/conversation/conversation";
import { cleanupFixtures, fixture } from "../../pi/test-fixture";
import { conversationRoutes } from "./conversation-routes";

afterEach(cleanupFixtures);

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

it("serves an older page from a retained session and rejects a replaced branch", async () => {
  const { cwd, agentDir, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const ids = Array.from({ length: 5 }, (_, index) =>
    manager.appendMessage({ role: "user", content: `message ${index}`, timestamp: index }),
  );
  const conversation = createConversation(
    () => {},
    () => {},
    undefined,
    undefined,
    undefined,
    () => 2,
  );
  const routes = conversationRoutes(conversation, () => {});
  const post = (body: unknown) =>
    routes.request("/transcript-page", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  try {
    expect(await conversation.open(manager)).toBe(true);
    const snapshot = conversation.snapshot().session;
    if (!snapshot?.transcriptWindow?.anchor || !snapshot.transcriptWindow.before)
      throw new Error("Missing transcript page cursor.");
    const revision = snapshot.transcriptWindow.revision;
    expect(revision).toBeDefined();
    expect(snapshot.entries.map((entry) => entry.id)).toEqual(ids.slice(3));
    const request = {
      sessionId: manager.getSessionId(),
      anchor: snapshot.transcriptWindow.anchor,
      end: snapshot.transcriptWindow.before,
      limit: snapshot.transcriptWindow.limit,
    };
    const older = await post(request);
    expect(older.status).toBe(200);
    expect(
      validateTranscriptPageResult(await older.json()).entries.map((entry) => entry.id),
    ).toEqual(ids.slice(1, 3));
    const later = Array.from({ length: 3 }, (_, index) =>
      manager.appendMessage({ role: "user", content: `later ${index}`, timestamp: index + 10 }),
    );
    expect(conversation.snapshot().session?.transcriptWindow?.revision).toBe(revision);
    const next = await post({ ...request, end: request.anchor, direction: "newer" });
    expect(next.status).toBe(200);
    const newer = validateTranscriptPageResult(await next.json());
    expect(newer.entries.map((entry) => entry.id)).toEqual(later.slice(0, 2));
    expect(newer.hasNewer).toBe(true);
    expect(newer.end).toBe(later[1]);
    const [firstClient, secondClient] = await Promise.all([
      post(request),
      post({ ...request, anchor: later[2], end: later[0] }),
    ]);
    expect(firstClient.status).toBe(200);
    expect(secondClient.status).toBe(200);
    expect(
      validateTranscriptPageResult(await firstClient.json()).entries.map((entry) => entry.id),
    ).toEqual(ids.slice(1, 3));
    expect(
      validateTranscriptPageResult(await secondClient.json()).entries.map((entry) => entry.id),
    ).toEqual([ids[4]!, later[0]!]);
    manager.branch(ids[0]!);
    manager.appendMessage({ role: "user", content: "other branch", timestamp: 6 });
    expect(conversation.snapshot().session?.transcriptWindow?.revision).not.toBe(revision);
    expect((await post(request)).status).toBe(409);
  } finally {
    await conversation.close();
  }
});
