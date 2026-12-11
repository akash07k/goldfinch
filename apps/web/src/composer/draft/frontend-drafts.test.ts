// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vite-plus/test";
import { setRemoteMode } from "../../platform/http";
import { countDraftsNeedingRecovery, initializeFrontendDrafts } from "./frontend-drafts";
import { createLocalDrafts } from "./local-drafts";
import { memoryStorage } from "../../test-support/memory-storage";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  setRemoteMode(false);
});

it("initializes local drafts even when automatic identity restoration is unavailable", async () => {
  const drafts = await initializeFrontendDrafts();
  expect(drafts.restorable).toBe(false);
  expect(drafts.error).toBeUndefined();
  const selection = {
    cwd: "C:\\project",
    sessionFile: "C:\\project\\one.jsonl",
    persistence: "unpersisted" as const,
    draft: "kept",
  };
  drafts.store?.save(selection);
  expect(drafts.store?.load(selection.sessionFile)?.draft).toBe("kept");
  drafts.coordinator?.close();
});

it("reclaims the desktop selection and draft after a fresh window session", async () => {
  const request = vi.fn((_name: string, _options: unknown, callback: (lock: Lock) => unknown) => {
    void callback({ name: "desktop", mode: "exclusive" });
    return Promise.resolve();
  });
  vi.stubGlobal("navigator", { locks: { request } });
  window.__TAURI__ = { core: { invoke: vi.fn() } };
  const selection = {
    cwd: "C:\\project",
    sessionFile: "C:\\project\\one.jsonl",
    persistence: "persisted" as const,
    draft: "kept",
  };
  try {
    const first = await initializeFrontendDrafts();
    first.store?.save(selection);
    first.store?.saveSelection(selection);
    sessionStorage.clear();
    const reopened = await initializeFrontendDrafts();
    expect(reopened.store?.loadSelection()?.sessionFile).toBe(selection.sessionFile);
    expect(reopened.store?.load(selection.sessionFile)?.draft).toBe("kept");
    first.coordinator?.close();
    reopened.coordinator?.close();
  } finally {
    delete window.__TAURI__;
    vi.unstubAllGlobals();
  }
});

it("reports an unavailable identity store without discarding local storage", async () => {
  vi.spyOn(window, "sessionStorage", "get").mockImplementation(() => {
    throw new Error("Session storage blocked");
  });
  const drafts = await initializeFrontendDrafts();
  expect(drafts.warning).toContain("Session storage blocked");
  expect(drafts.restorable).toBe(false);
  expect(drafts.store).toBeDefined();
  drafts.coordinator?.close();
});

it("keeps local drafts available when cross-frontend coordination is unavailable", async () => {
  vi.stubGlobal("BroadcastChannel", undefined);
  try {
    const drafts = await initializeFrontendDrafts();
    expect(drafts.store).toBeDefined();
    expect(drafts.coordinator).toBeUndefined();
    expect(drafts.coordinationError).toContain("Cannot coordinate with other frontends");
  } finally {
    vi.unstubAllGlobals();
  }
});

it("coordinates between initialized frontends when Web Locks are unavailable", async () => {
  vi.stubGlobal("navigator", { locks: undefined });
  const first = await initializeFrontendDrafts();
  const second = await initializeFrontendDrafts();
  const selection = {
    cwd: "C:\\project",
    sessionFile: "C:\\project\\one.jsonl",
    persistence: "unpersisted" as const,
    draft: "kept",
  };
  try {
    if (!first.store || !first.coordinator || !second.store || !second.coordinator)
      throw new Error("Missing draft coordination");
    second.store.save(selection);
    const owner = first.store.list()[0]?.frontendId;
    if (!owner) throw new Error("Missing draft owner");
    const capture = await first.coordinator.capture(owner, selection);
    const prepared = await first.coordinator.prepare(capture, new AbortController().signal);
    await prepared.commit();
    expect(second.store.load(selection.sessionFile)).toBeNull();
  } finally {
    first.coordinator?.close();
    second.coordinator?.close();
    vi.unstubAllGlobals();
  }
});

it("reports local storage failure without claiming it is available", async () => {
  vi.spyOn(window, "localStorage", "get").mockImplementation(() => {
    throw new Error("Local storage blocked");
  });
  const drafts = await initializeFrontendDrafts();
  expect(drafts.error).toContain("Local storage blocked");
  expect(drafts.store).toBeUndefined();
});

it("does not fall back to another backend when its address is invalid", async () => {
  setRemoteMode(true, new Error("Invalid backend"));
  const drafts = await initializeFrontendDrafts();
  expect(drafts.error).toContain("Invalid backend");
  expect(drafts.store).toBeUndefined();
});

it("counts this frontend's drafts that may require manual recovery across backends", () => {
  const storage = memoryStorage();
  const store = createLocalDrafts(storage, "local", "desktop");
  const otherBackend = createLocalDrafts(storage, "remote:example", "desktop");
  const otherFrontend = createLocalDrafts(storage, "local", "other");
  const selection = {
    cwd: "C:\\project",
    sessionFile: "C:\\one.jsonl",
    persistence: "unpersisted" as const,
    draft: "kept",
  };
  store.save(selection);
  store.save({ ...selection, sessionFile: "C:\\two.jsonl", persistence: "persisted" });
  otherBackend.save({ ...selection, sessionFile: "C:\\three.jsonl", persistence: "uncertain" });
  otherFrontend.save({ ...selection, sessionFile: "C:\\four.jsonl" });
  expect(countDraftsNeedingRecovery({ store, restorable: true })).toBe(2);
  expect(countDraftsNeedingRecovery({ store, restorable: false })).toBe(3);
  expect(() => countDraftsNeedingRecovery({ restorable: false, error: "Storage blocked" })).toThrow(
    "Storage blocked",
  );
});
