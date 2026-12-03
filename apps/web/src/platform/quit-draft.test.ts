// @vitest-environment happy-dom
import { expect, it, vi } from "vite-plus/test";
import { installQuitDraftBridge, isQuitDraftPaused, registerQuitDraft } from "./quit-draft";
import { finishLocalEditorQuit } from "../../../desktop/src-tauri/bootstrap/local-editor-quit.js";
import { setRemoteMode } from "./http";
import { countDraftsNeedingRecovery } from "../composer/draft/frontend-drafts";
import { createLocalDrafts } from "../composer/draft/local-drafts";
import { memoryStorage } from "../test-support/memory-storage";

vi.mock("../../../desktop/src-tauri/bootstrap/local-editor-quit.js", () => ({
  finishLocalEditorQuit: vi.fn().mockResolvedValue(undefined),
}));

it("checks locally stored drafts after flushing editors before acknowledging Quit", async () => {
  const store = createLocalDrafts(memoryStorage(), "local", "desktop");
  const selection = {
    cwd: "C:\\project",
    sessionFile: "C:\\one.jsonl",
    persistence: "unpersisted" as const,
    draft: "unmounted",
  };
  store.save(selection);
  const editor = {
    prepare: vi.fn(async () => store.save({ ...selection, sessionFile: "C:\\two.jsonl" })),
    settle: vi.fn(),
  };
  const remove = registerQuitDraft(editor);
  const reply = vi.fn().mockResolvedValue(undefined);
  const dispose = installQuitDraftBridge(reply, async () =>
    countDraftsNeedingRecovery({ store, restorable: true }),
  );
  try {
    window.dispatchEvent(new CustomEvent("goldfinch:prepare-quit", { detail: "quit" }));
    await vi.waitFor(() => expect(reply).toHaveBeenCalledWith("quit", null, [], 2));
  } finally {
    dispose();
    remove();
  }
});

it("reports local draft inspection errors instead of confirming Quit", async () => {
  const reply = vi.fn().mockResolvedValue(undefined);
  const dispose = installQuitDraftBridge(reply, async () => {
    throw new Error("Cannot read local drafts");
  });
  try {
    window.dispatchEvent(new CustomEvent("goldfinch:prepare-quit", { detail: "quit" }));
    await vi.waitFor(() =>
      expect(reply).toHaveBeenCalledWith("quit", "Cannot read local drafts", []),
    );
  } finally {
    dispose();
  }
});

it("settles local drafts without shutting down the remote backend", async () => {
  setRemoteMode(true);
  const editor = { prepare: vi.fn(), settle: vi.fn(), switch: vi.fn() };
  const remove = registerQuitDraft(editor);
  const reply = vi.fn().mockResolvedValue(undefined);
  const dispose = installQuitDraftBridge(reply);
  try {
    window.dispatchEvent(new CustomEvent("goldfinch:prepare-quit", { detail: "quit" }));
    await vi.waitFor(() => expect(reply).toHaveBeenCalledWith("quit", null, []));
    window.dispatchEvent(new CustomEvent("goldfinch:settle-quit", { detail: "settle" }));
    await vi.waitFor(() => expect(reply).toHaveBeenCalledWith("settle", null, []));
    expect(editor.switch).toHaveBeenCalledOnce();
    expect(editor.settle).not.toHaveBeenCalled();
    expect(finishLocalEditorQuit).not.toHaveBeenCalled();
  } finally {
    dispose();
    remove();
    setRemoteMode(false);
    vi.clearAllMocks();
  }
});

it("finalizes the owned Local backend after settling remote drafts", async () => {
  setRemoteMode(true);
  const editor = { prepare: vi.fn(), settle: vi.fn(), switch: vi.fn() };
  const remove = registerQuitDraft(editor);
  const reply = vi.fn().mockResolvedValue(undefined);
  const dispose = installQuitDraftBridge(reply);
  try {
    window.dispatchEvent(new CustomEvent("goldfinch:prepare-quit", { detail: "quit" }));
    await vi.waitFor(() => expect(reply).toHaveBeenCalledWith("quit", null, []));
    window.dispatchEvent(
      new CustomEvent("goldfinch:settle-quit", {
        detail: { id: "settle", localEndpoint: "http://127.0.0.1:1234" },
      }),
    );
    await vi.waitFor(() => expect(reply).toHaveBeenCalledWith("settle", null, []));
    expect(editor.switch).toHaveBeenCalledOnce();
    expect(editor.settle).not.toHaveBeenCalled();
    expect(finishLocalEditorQuit).toHaveBeenCalledExactlyOnceWith(
      "http://127.0.0.1:1234",
      expect.any(Function),
    );
  } finally {
    dispose();
    remove();
    setRemoteMode(false);
    vi.clearAllMocks();
  }
});

it("does not finalize Local when remote Quit is canceled while the token is pending", async () => {
  setRemoteMode(true);
  let resolve!: () => void;
  const pending = new Promise<void>((done) => (resolve = done));
  let activeAfterCancel = true;
  vi.mocked(finishLocalEditorQuit).mockImplementationOnce(async (_endpoint, isActive) => {
    await pending;
    activeAfterCancel = isActive();
  });
  const reply = vi.fn().mockResolvedValue(undefined);
  const dispose = installQuitDraftBridge(reply);
  try {
    window.dispatchEvent(new CustomEvent("goldfinch:prepare-quit", { detail: "quit" }));
    await vi.waitFor(() => expect(reply).toHaveBeenCalledWith("quit", null, []));
    window.dispatchEvent(
      new CustomEvent("goldfinch:settle-quit", {
        detail: { id: "settle", localEndpoint: "http://127.0.0.1:1234" },
      }),
    );
    await vi.waitFor(() => expect(finishLocalEditorQuit).toHaveBeenCalledOnce());
    window.dispatchEvent(new CustomEvent("goldfinch:release-quit", { detail: "quit" }));
    resolve();
    await vi.waitFor(() => expect(activeAfterCancel).toBe(false));
    expect(reply).not.toHaveBeenCalledWith("settle", null, []);
  } finally {
    resolve();
    dispose();
    setRemoteMode(false);
    vi.clearAllMocks();
  }
});

it("prepares and settles every retained editor before acknowledging Quit", async () => {
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => (finish = resolve));
  const first = {
    prepare: vi.fn().mockResolvedValue(undefined),
    settle: vi.fn().mockRejectedValue(new Error("Cannot stop")),
  };
  const second = {
    prepare: vi
      .fn()
      .mockResolvedValue({ cwd: "C:\\project", sessionFile: "C:\\session.jsonl", count: 2 }),
    settle: vi.fn().mockReturnValue(pending),
  };
  const removeFirst = registerQuitDraft(first);
  const removeSecond = registerQuitDraft(second);
  const reply = vi.fn().mockResolvedValue(undefined);
  const dispose = installQuitDraftBridge(reply);
  try {
    window.dispatchEvent(new CustomEvent("goldfinch:prepare-quit", { detail: "quit" }));
    await vi.waitFor(() =>
      expect(reply).toHaveBeenCalledWith("quit", null, [
        { cwd: "C:\\project", sessionFile: "C:\\session.jsonl", count: 2 },
      ]),
    );
    expect(first.prepare).toHaveBeenCalledOnce();
    expect(second.prepare).toHaveBeenCalledOnce();
    window.dispatchEvent(new CustomEvent("goldfinch:settle-quit", { detail: "settle" }));
    await vi.waitFor(() => expect(second.settle).toHaveBeenCalledOnce());
    expect(reply).not.toHaveBeenCalledWith("settle", expect.anything());
    finish();
    await vi.waitFor(() => expect(reply).toHaveBeenCalledWith("settle", "Cannot stop", []));
  } finally {
    finish();
    dispose();
    removeFirst();
    removeSecond();
  }
});

it("checks pending extension updates after draft settlement and reports failure", async () => {
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => (finish = resolve));
  const editor = {
    prepare: vi.fn().mockResolvedValue(undefined),
    settle: vi.fn().mockReturnValue(pending),
  };
  const remove = registerQuitDraft(editor);
  const reply = vi.fn().mockResolvedValue(undefined);
  vi.mocked(finishLocalEditorQuit).mockRejectedValueOnce(
    new Error("Pending extension editor updates"),
  );
  const dispose = installQuitDraftBridge(reply);
  try {
    window.dispatchEvent(new CustomEvent("goldfinch:prepare-quit", { detail: "quit" }));
    await vi.waitFor(() => expect(reply).toHaveBeenCalledWith("quit", null, []));
    window.dispatchEvent(new CustomEvent("goldfinch:settle-quit", { detail: "settle" }));
    await vi.waitFor(() => expect(editor.settle).toHaveBeenCalledOnce());
    expect(finishLocalEditorQuit).not.toHaveBeenCalled();
    finish();
    await vi.waitFor(() =>
      expect(reply).toHaveBeenCalledWith("settle", "Pending extension editor updates", []),
    );
    expect(finishLocalEditorQuit).toHaveBeenCalledExactlyOnceWith("", expect.any(Function));
  } finally {
    finish();
    dispose();
    remove();
    vi.resetAllMocks();
  }
});

it("does not finalize a canceled Quit when its token request returns late", async () => {
  let resolve!: () => void;
  const pending = new Promise<void>((done) => (resolve = done));
  let activeAfterCancel = true;
  vi.mocked(finishLocalEditorQuit).mockImplementationOnce(async (_endpoint, isActive) => {
    await pending;
    activeAfterCancel = isActive();
  });
  const reply = vi.fn().mockResolvedValue(undefined);
  const dispose = installQuitDraftBridge(reply);
  try {
    window.dispatchEvent(new CustomEvent("goldfinch:prepare-quit", { detail: "first" }));
    await vi.waitFor(() => expect(reply).toHaveBeenCalledWith("first", null, []));
    window.dispatchEvent(new CustomEvent("goldfinch:settle-quit", { detail: "settle" }));
    await vi.waitFor(() => expect(finishLocalEditorQuit).toHaveBeenCalledOnce());
    window.dispatchEvent(new CustomEvent("goldfinch:release-quit", { detail: "first" }));
    window.dispatchEvent(new CustomEvent("goldfinch:prepare-quit", { detail: "second" }));
    await vi.waitFor(() => expect(reply).toHaveBeenCalledWith("second", null, []));
    resolve();
    await vi.waitFor(() => expect(activeAfterCancel).toBe(false));
    expect(reply).not.toHaveBeenCalledWith("settle", null, []);
  } finally {
    resolve();
    dispose();
    vi.resetAllMocks();
  }
});

it("ignores an old finish response after cancellation and a new Quit", async () => {
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => (finish = resolve));
  vi.mocked(finishLocalEditorQuit).mockReturnValueOnce(pending);
  const reply = vi.fn().mockResolvedValue(undefined);
  const dispose = installQuitDraftBridge(reply);
  try {
    window.dispatchEvent(new CustomEvent("goldfinch:prepare-quit", { detail: "first" }));
    await vi.waitFor(() => expect(reply).toHaveBeenCalledWith("first", null, []));
    window.dispatchEvent(new CustomEvent("goldfinch:settle-quit", { detail: "old-settle" }));
    await vi.waitFor(() =>
      expect(finishLocalEditorQuit).toHaveBeenCalledWith("", expect.any(Function)),
    );
    window.dispatchEvent(new CustomEvent("goldfinch:release-quit", { detail: "first" }));
    window.dispatchEvent(new CustomEvent("goldfinch:prepare-quit", { detail: "second" }));
    await vi.waitFor(() => expect(reply).toHaveBeenCalledWith("second", null, []));
    finish();
    await pending;
    await Promise.resolve();
    await Promise.resolve();
    expect(isQuitDraftPaused()).toBe(true);
    expect(reply).not.toHaveBeenCalledWith("old-settle", null, []);
  } finally {
    finish();
    dispose();
    vi.resetAllMocks();
  }
});
