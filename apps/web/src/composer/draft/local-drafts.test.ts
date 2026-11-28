import { expect, it } from "vite-plus/test";
import type { ConversationSelection } from "contracts";
import { createLocalDrafts } from "./local-drafts";
import { memoryStorage } from "../../test-support/memory-storage";
import { setBackendPathStyle } from "../../sessions/session-path";

function selection(draft: string, sessionFile = "C:\\project\\one.jsonl"): ConversationSelection {
  return { cwd: "C:\\project", sessionFile, persistence: "unpersisted", draft };
}

it("isolates drafts by frontend, backend, and conversation and restores them on reopening", () => {
  const storage = memoryStorage();
  const first = createLocalDrafts(storage, "backend-a", "frontend-a");
  const second = createLocalDrafts(storage, "backend-a", "frontend-b");
  const otherBackend = createLocalDrafts(storage, "backend-b", "frontend-a");
  first.save(selection("first"));
  first.save(selection("other conversation", "C:\\project\\two.jsonl"));
  second.save(selection("second"));
  otherBackend.save(selection("other backend"));

  first.save(selection(""));
  expect(second.load("C:\\project\\one.jsonl")?.draft).toBe("second");
  expect(otherBackend.load("C:\\project\\one.jsonl")?.draft).toBe("other backend");
  const reopened = createLocalDrafts(storage, "backend-a", "frontend-a");
  expect(reopened.load("C:\\project\\two.jsonl")?.draft).toBe("other conversation");
  expect(reopened.list()).toHaveLength(2);
  expect(reopened.listOwn().map((entry) => entry.draft)).toEqual(["other conversation"]);
  expect(reopened.listOwn("all").map((entry) => entry.draft)).toEqual([
    "other conversation",
    "other backend",
  ]);
});

it("remembers each frontend's selected conversation without storing draft text in selection metadata", () => {
  const storage = memoryStorage();
  const first = createLocalDrafts(storage, "backend-a", "frontend-a");
  const second = createLocalDrafts(storage, "backend-a", "frontend-b");
  const otherBackend = createLocalDrafts(storage, "backend-b", "frontend-a");
  const selected = selection("private text");
  first.saveSelection(selected);
  second.saveSelection(selection("other", "C:\\project\\two.jsonl"));
  otherBackend.saveSelection(selection("third", "C:\\project\\three.jsonl"));
  expect(createLocalDrafts(storage, "backend-a", "frontend-a").loadSelection()).toEqual({
    ...selected,
    draft: "",
  });
  expect(second.loadSelection()?.sessionFile).toBe("C:\\project\\two.jsonl");
  expect(otherBackend.loadSelection()?.sessionFile).toBe("C:\\project\\three.jsonl");
  expect(storage.getItem('goldfinch:selection:["backend-a","frontend-a"]')).not.toContain(
    "private text",
  );
  first.saveSelection(null);
  expect(first.loadSelection()).toBeNull();
  expect(second.loadSelection()?.sessionFile).toBe("C:\\project\\two.jsonl");
});

it("reports storage errors and invalid data instead of treating them as saved drafts", () => {
  const storage = memoryStorage();
  const drafts = createLocalDrafts(storage, "backend", "frontend");
  storage.setItem = () => {
    throw new Error("Storage full");
  };
  expect(() => drafts.save(selection("unsaved"))).toThrow("Storage full");

  const corrupted = memoryStorage();
  corrupted.setItem('goldfinch:draft:["backend","frontend","c:\\\\project\\\\one.jsonl"]', "{}");
  expect(() => createLocalDrafts(corrupted, "backend", "frontend").list()).toThrow();
});

it("lists POSIX drafts before the backend reports its path style", () => {
  const storage = memoryStorage();
  const drafts = createLocalDrafts(storage, "backend", "frontend");
  try {
    setBackendPathStyle("posix");
    drafts.save({
      cwd: "/home/User",
      sessionFile: "/home/User/one.jsonl",
      persistence: "unpersisted",
      draft: "offline",
    });

    setBackendPathStyle("windows");
    expect(drafts.list()[0]?.selection.draft).toBe("offline");
  } finally {
    setBackendPathStyle("windows");
  }
});

it("refuses to delete an owned draft that changed and was restored", () => {
  const storage = memoryStorage();
  const drafts = createLocalDrafts(storage, "backend", "owner");
  drafts.save(selection("original"));
  const captured = drafts.captureOwn("owner", selection("original"));
  drafts.save(selection("changed"));
  drafts.save(selection("original"));
  expect(() => drafts.removeCaptured(captured)).toThrow(/changed/i);
  expect(drafts.load("C:\\project\\one.jsonl")?.draft).toBe("original");
});

it("removes only the captured owned draft and preserves it when storage fails", () => {
  const storage = memoryStorage();
  const drafts = createLocalDrafts(storage, "backend", "owner");
  const other = createLocalDrafts(storage, "backend", "other");
  drafts.save(selection("first"));
  other.save(selection("other"));
  expect(() => drafts.captureOwn("other", selection("other"))).toThrow(/owner/i);
  const captured = drafts.captureOwn("owner", selection("first"));
  const remove = storage.removeItem.bind(storage);
  storage.removeItem = () => {
    throw new Error("Storage blocked");
  };
  expect(() => drafts.removeCaptured(captured)).toThrow("Storage blocked");
  expect(drafts.load("C:\\project\\one.jsonl")?.draft).toBe("first");
  storage.removeItem = remove;
  drafts.removeCaptured(captured);
  expect(drafts.load("C:\\project\\one.jsonl")).toBeNull();
  expect(other.load("C:\\project\\one.jsonl")?.draft).toBe("other");
});
