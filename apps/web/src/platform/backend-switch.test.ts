// @vitest-environment happy-dom
import { expect, it, vi } from "vite-plus/test";
import {
  installQuitDraftBridge,
  isQuitDraftPaused,
  registerQuitDraft,
  startBackendSwitch,
  UnsavedDraftError,
} from "./quit-draft";

it("pauses edits, gathers attachments, and settles without invoking Quit", async () => {
  const editor = {
    prepare: vi.fn().mockResolvedValue({ cwd: "/project", sessionFile: "/session", count: 2 }),
    settle: vi.fn(),
    switch: vi.fn().mockResolvedValue(undefined),
  };
  const remove = registerQuitDraft(editor);
  const transition = startBackendSwitch();
  try {
    expect(isQuitDraftPaused()).toBe(true);
    expect(await transition.prepare()).toEqual({
      attachments: [{ cwd: "/project", sessionFile: "/session", count: 2 }],
      unsavedDrafts: [],
    });
    await transition.settle(false);
    expect(editor.switch).toHaveBeenCalledOnce();
    expect(editor.settle).not.toHaveBeenCalled();
  } finally {
    transition.cancel();
    remove();
  }
  expect(isQuitDraftPaused()).toBe(false);
});

it("starts a backend switch without the secure-context randomUUID API", async () => {
  vi.stubGlobal("crypto", {
    getRandomValues: (bytes: Uint8Array) => {
      bytes.fill(1);
      return bytes;
    },
  });
  let transition: ReturnType<typeof startBackendSwitch> | undefined;
  try {
    transition = startBackendSwitch();
    await transition.prepare();
    await transition.settle(false);
  } finally {
    transition?.cancel();
    vi.unstubAllGlobals();
  }
});

it("requires explicit consent before discarding a draft that could not be saved", async () => {
  const failure = new UnsavedDraftError(new Error("Storage unavailable"), {
    cwd: "/project",
    sessionFile: "/session",
    count: 1,
  });
  const editor = {
    prepare: vi.fn().mockRejectedValue(failure),
    settle: vi.fn(),
    switch: vi.fn().mockRejectedValue(failure),
  };
  const remove = registerQuitDraft(editor);
  const transition = startBackendSwitch();
  try {
    expect(await transition.prepare()).toEqual({
      attachments: [{ cwd: "/project", sessionFile: "/session", count: 1 }],
      unsavedDrafts: ["Storage unavailable"],
    });
    await expect(transition.settle(false)).rejects.toThrow("Storage unavailable");
    await expect(transition.settle(true)).resolves.toBeUndefined();
    expect(editor.settle).not.toHaveBeenCalled();
  } finally {
    transition.cancel();
    remove();
  }
});

it("does not bypass unrelated unfinished work when discarding a draft", async () => {
  const remove = registerQuitDraft({
    prepare: async () => {},
    settle: async () => {},
    switch: async () => {
      throw new Error("Wait for the provider operation.");
    },
  });
  const transition = startBackendSwitch();
  try {
    await transition.prepare();
    await expect(transition.settle(true)).rejects.toThrow("provider operation");
  } finally {
    transition.cancel();
    remove();
  }
});

it("does not run concurrent switch settlements twice", async () => {
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const settle = vi.fn().mockReturnValue(pending);
  const remove = registerQuitDraft({
    prepare: async () => {},
    settle: async () => {},
    switch: settle,
  });
  const transition = startBackendSwitch();
  try {
    await transition.prepare();
    const first = transition.settle(false);
    await expect(transition.settle(false)).rejects.toThrow("already in progress");
    finish();
    await first;
    await expect(transition.settle(false)).rejects.toThrow("already in progress");
    expect(settle).toHaveBeenCalledOnce();
  } finally {
    finish();
    transition.cancel();
    remove();
  }
});

it("does not let a canceled preparation release a later switch", async () => {
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const remove = registerQuitDraft({ prepare: () => pending, settle: async () => {} });
  const first = startBackendSwitch();
  const preparing = first.prepare();
  first.cancel();
  const second = startBackendSwitch();
  try {
    finish();
    await expect(preparing).rejects.toThrow("canceled");
    expect(isQuitDraftPaused()).toBe(true);
  } finally {
    second.cancel();
    remove();
  }
});

it("reports an active backend switch to a concurrent native Quit", async () => {
  const reply = vi.fn().mockResolvedValue(undefined);
  const dispose = installQuitDraftBridge(reply);
  const transition = startBackendSwitch();
  try {
    window.dispatchEvent(new CustomEvent("goldfinch:prepare-quit", { detail: "quit" }));
    await vi.waitFor(() =>
      expect(reply).toHaveBeenCalledWith("quit", "A backend switch is in progress.", []),
    );
    expect(isQuitDraftPaused()).toBe(true);
  } finally {
    transition.cancel();
    dispose();
  }
});
