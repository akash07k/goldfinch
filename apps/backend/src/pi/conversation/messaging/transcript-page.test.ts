import { expect, it } from "bun:test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { createHistoryRevision, transcriptPage, transcriptPageAfter } from "./transcript-page";

it("changes the history revision for branch switches and edits, but not appended messages", () => {
  const manager = SessionManager.inMemory(process.cwd());
  const revision = createHistoryRevision(manager);
  const initial = revision();
  const first = manager.appendMessage({ role: "user", content: "first", timestamp: 0 });
  expect(revision()).toBe(initial);
  manager.appendMessage({ role: "user", content: "second", timestamp: 1 });
  expect(revision()).toBe(initial);
  manager.branch(first);
  manager.appendMessage({ role: "user", content: "other branch", timestamp: 2 });
  const switched = revision();
  expect(switched).not.toBe(initial);
  manager.appendContextEdit(first, { content: "edited" });
  const edited = revision();
  expect(edited).not.toBe(switched);
  manager.resetLeaf();
  manager.appendCustomEntry("cleared");
  expect(revision()).not.toBe(edited);
});

it("reads bounded pages backwards without losing entries at page boundaries", () => {
  const manager = SessionManager.inMemory(process.cwd());
  const ids = Array.from({ length: 5 }, (_, index) =>
    manager.appendMessage({ role: "user", content: `message ${index}`, timestamp: index }),
  );
  const latest = transcriptPage(manager, { limit: 2 });
  expect(latest.entries.map((entry) => entry.id)).toEqual(ids.slice(3));
  expect(latest.before).toBe(ids[2]);
  const older = transcriptPage(manager, { limit: 2, anchor: latest.anchor, end: latest.before });
  expect(older.entries.map((entry) => entry.id)).toEqual(ids.slice(1, 3));
  const oldest = transcriptPage(manager, { limit: 2, anchor: latest.anchor, end: older.before });
  expect(oldest.entries.map((entry) => entry.id)).toEqual(ids.slice(0, 1));
  expect(oldest.before).toBeUndefined();
});

it("keeps a displayed extension message with its assistant group", () => {
  const manager = SessionManager.inMemory(process.cwd());
  const user = manager.appendMessage({ role: "user", content: "question", timestamp: 0 });
  const first = manager.appendCustomMessageEntry("one", "first", true);
  manager.appendCustomEntry("hidden");
  const second = manager.appendCustomMessageEntry("two", "second", true);
  const latest = transcriptPage(manager, { limit: 1 });
  expect(latest.entries.map((entry) => entry.id)).toEqual([first, second]);
  expect(latest.before).toBe(user);
});

it("rejects cursors from another branch or a changed earlier message", () => {
  const manager = SessionManager.inMemory(process.cwd());
  const first = manager.appendMessage({ role: "user", content: "one", timestamp: 1 });
  manager.appendMessage({ role: "user", content: "two", timestamp: 2 });
  const page = transcriptPage(manager, { limit: 1 });
  manager.branch(first);
  manager.appendMessage({ role: "user", content: "other branch", timestamp: 3 });
  expect(() =>
    transcriptPage(manager, { limit: 1, anchor: page.anchor, end: page.before }),
  ).toThrow("Transcript history changed");

  const current = transcriptPage(manager, { limit: 1 });
  manager.appendContextEdit(first, { content: "edited" });
  expect(() =>
    transcriptPage(manager, { limit: 1, anchor: current.anchor, end: current.before }),
  ).toThrow("Transcript history changed");
});

it("reads every newer page without skipping messages that arrived while viewing history", () => {
  const manager = SessionManager.inMemory(process.cwd());
  const ids = Array.from({ length: 7 }, (_, index) =>
    manager.appendMessage({ role: "user", content: `message ${index}`, timestamp: index }),
  );
  const first = transcriptPageAfter(manager, { limit: 2, anchor: ids[1]!, end: ids[1]! });
  expect(first.entries.map((entry) => entry.id)).toEqual(ids.slice(2, 4));
  expect(first.hasNewer).toBe(true);
  const second = transcriptPageAfter(manager, {
    limit: 2,
    anchor: first.anchor,
    end: first.end!,
  });
  expect(second.entries.map((entry) => entry.id)).toEqual(ids.slice(4, 6));
  expect(second.hasNewer).toBe(true);
  const third = transcriptPageAfter(manager, {
    limit: 2,
    anchor: second.anchor,
    end: second.end!,
  });
  expect(third.entries.map((entry) => entry.id)).toEqual(ids.slice(6));
  expect(third.hasNewer).toBe(false);
});

it("keeps an assistant group together when it grows after a page anchor", () => {
  const manager = SessionManager.inMemory(process.cwd());
  manager.appendMessage({ role: "user", content: "question", timestamp: 0 });
  const first = manager.appendCustomMessageEntry("one", "first", true);
  const second = manager.appendCustomMessageEntry("two", "second", true);
  const page = transcriptPageAfter(manager, { limit: 1, anchor: first, end: first });
  expect(page.entries.map((entry) => entry.id)).toEqual([first, second]);
  expect(page.end).toBe(second);
});

it("rejects newer pages when the old view was edited or replaced", () => {
  const manager = SessionManager.inMemory(process.cwd());
  const first = manager.appendMessage({ role: "user", content: "first", timestamp: 0 });
  const second = manager.appendMessage({ role: "user", content: "second", timestamp: 1 });
  manager.branch(first);
  manager.appendMessage({ role: "user", content: "different branch", timestamp: 2 });
  expect(() => transcriptPageAfter(manager, { limit: 1, anchor: second, end: second })).toThrow(
    "Transcript history changed",
  );
  const anchor = manager.getLeafId()!;
  manager.appendContextEdit(first, { content: "edited" });
  expect(() => transcriptPageAfter(manager, { limit: 1, anchor, end: anchor })).toThrow(
    "Transcript history changed",
  );
});

it("navigates across compaction metadata without dropping messages", () => {
  const manager = SessionManager.inMemory(process.cwd());
  const first = manager.appendMessage({ role: "user", content: "first", timestamp: 0 });
  const second = manager.appendMessage({ role: "user", content: "second", timestamp: 1 });
  manager.appendCompaction("summary", first, 100);
  const third = manager.appendMessage({ role: "user", content: "third", timestamp: 2 });
  const newer = transcriptPageAfter(manager, { limit: 1, anchor: second, end: second });
  expect(newer.entries.map((entry) => entry.id)).toEqual([third]);
  const older = transcriptPage(manager, { limit: 1, anchor: third, end: newer.before });
  expect(older.entries.map((entry) => entry.id)).toEqual([second]);
});
