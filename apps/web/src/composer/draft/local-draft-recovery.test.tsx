// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { unavailable } from "../../test-support/unavailable";
import { createLocalDrafts } from "./local-drafts";
import { frontendDraftsContext } from "./frontend-drafts";
import { LocalDraftRecovery } from "./local-draft-recovery";
import { memoryStorage } from "../../test-support/memory-storage";
import { registerDeletionDraft } from "../../sessions/recovery/deletion-draft";
import { createDraftCoordinator } from "./draft-coordination";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const selection = {
  cwd: "C:\\project",
  sessionFile: "C:\\missing.jsonl",
  persistence: "unpersisted" as const,
  draft: "old frontend text",
};

afterEach(() => vi.restoreAllMocks());

async function waitEnabled(button: HTMLButtonElement) {
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(unavailable(button)).toBe(false);
  });
}

it("shows draft review only while this backend has saved drafts, including cross-frontend updates", async () => {
  const storage = memoryStorage();
  const current = createLocalDrafts(storage, "backend", "current");
  const other = createLocalDrafts(storage, "backend", "other");
  const differentBackend = createLocalDrafts(storage, "other backend", "other");
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const review = () =>
    [...container.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Review saved local drafts"),
    );
  try {
    await act(async () =>
      root.render(
        <frontendDraftsContext.Provider value={{ store: current, restorable: true }}>
          <LocalDraftRecovery />
        </frontendDraftsContext.Provider>,
      ),
    );
    expect(review()).toBeUndefined();
    await act(async () => current.save(selection));
    expect(review()).toBeDefined();
    await act(async () => current.save({ ...selection, draft: "" }));
    expect(review()).toBeUndefined();
    await act(async () => {
      differentBackend.save(selection);
      window.dispatchEvent(new StorageEvent("storage"));
    });
    expect(review()).toBeUndefined();
    await act(async () => {
      other.save(selection);
      window.dispatchEvent(new StorageEvent("storage"));
    });
    expect(review()).toBeDefined();
    await act(async () => {
      other.save({ ...selection, draft: "" });
      window.dispatchEvent(new StorageEvent("storage"));
    });
    expect(review()).toBeUndefined();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("reads the saved drafts again only after a change, not on each render or keystroke", async () => {
  const current = createLocalDrafts(memoryStorage(), "backend", "current");
  const list = vi.spyOn(current, "list");
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const view = () => (
    <frontendDraftsContext.Provider value={{ store: current, restorable: true }}>
      <LocalDraftRecovery />
    </frontendDraftsContext.Provider>
  );
  try {
    await act(async () => root.render(view()));
    list.mockClear();
    await act(async () => root.render(view()));
    expect(list).not.toHaveBeenCalled();
    await act(async () => current.save(selection));
    expect(list).toHaveBeenCalledTimes(1);
    await act(async () => container.querySelector("button")?.click());
    list.mockClear();
    await act(async () => current.save({ ...selection, draft: "typed more" }));
    expect(container.querySelector("textarea")?.value).toBe("typed more");
    expect(list).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("returns focus to notifications when another frontend removes the last reviewed draft", async () => {
  const storage = memoryStorage();
  const current = createLocalDrafts(storage, "backend", "current");
  const other = createLocalDrafts(storage, "backend", "other");
  other.save(selection);
  const notifications = document.body.appendChild(document.createElement("button"));
  notifications.id = "notifications-trigger";
  const elsewhere = document.body.appendChild(document.createElement("button"));
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <frontendDraftsContext.Provider value={{ store: current, restorable: true }}>
          <LocalDraftRecovery />
        </frontendDraftsContext.Provider>,
      ),
    );
    await act(async () => container.querySelector("button")?.click());
    const draft = container.querySelector("textarea");
    if (!draft) throw new Error("Missing draft review");
    draft.focus();
    expect(document.activeElement).toBe(draft);
    await act(async () => {
      other.save({ ...selection, draft: "" });
      window.dispatchEvent(new StorageEvent("storage"));
    });
    expect(container.querySelector("textarea")).toBeNull();
    expect(document.activeElement).toBe(notifications);
    await act(async () => {
      other.save(selection);
      window.dispatchEvent(new StorageEvent("storage"));
    });
    elsewhere.focus();
    await act(async () => {
      other.save({ ...selection, draft: "" });
      window.dispatchEvent(new StorageEvent("storage"));
    });
    expect(document.activeElement).toBe(elsewhere);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    notifications.remove();
    elsewhere.remove();
  }
});

it("confirms before deleting a saved draft that has no open editor", async () => {
  const storage = memoryStorage();
  const store = createLocalDrafts(storage, "backend", "current");
  store.save(selection);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <frontendDraftsContext.Provider value={{ store, restorable: true }}>
          <LocalDraftRecovery />
        </frontendDraftsContext.Provider>,
      ),
    );
    await act(async () => container.querySelector("button")?.click());
    const remove = [...container.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Delete saved draft"),
    );
    if (!remove) throw new Error("Missing draft deletion");
    await act(async () => remove.click());
    expect(store.load(selection.sessionFile)?.draft).toBe(selection.draft);
    const confirm = [...document.querySelectorAll("button")].find(
      (button) => button.textContent === "Delete draft",
    );
    if (!confirm) throw new Error("Missing delete confirmation");
    await act(async () => confirm.click());
    expect(store.load(selection.sessionFile)).toBeNull();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("returns focus to the review button if the delete trigger becomes disabled", async () => {
  const storage = memoryStorage();
  const store = createLocalDrafts(storage, "backend", "current");
  store.save(selection);
  const notifications = document.body.appendChild(document.createElement("button"));
  notifications.id = "notifications-trigger";
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <frontendDraftsContext.Provider value={{ store, restorable: true }}>
          <LocalDraftRecovery />
        </frontendDraftsContext.Provider>,
      ),
    );
    await act(async () => container.querySelector("button")?.click());
    const remove = [...container.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Delete saved draft"),
    );
    if (!remove) throw new Error("Missing draft deletion");
    await act(async () => remove.click());
    remove.setAttribute("aria-disabled", "true");
    const cancel = [...document.querySelectorAll("button")].find(
      (button) => button.textContent === "Cancel",
    );
    if (!cancel) throw new Error("Missing cancel button");
    await act(async () => cancel.click());
    await vi.waitFor(() => expect(document.activeElement).toBe(container.querySelector("button")));
  } finally {
    await act(async () => root.unmount());
    container.remove();
    notifications.remove();
  }
});

it("preserves drafts whose owner is not known to this frontend", async () => {
  const storage = memoryStorage();
  const store = createLocalDrafts(storage, "backend", "current");
  const other = createLocalDrafts(storage, "backend", "other");
  other.save(selection);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <frontendDraftsContext.Provider value={{ store, restorable: true }}>
          <LocalDraftRecovery />
        </frontendDraftsContext.Provider>,
      ),
    );
    await act(async () => container.querySelector("button")?.click());
    const remove = [...container.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Delete saved draft"),
    );
    if (!remove) throw new Error("Missing draft deletion");
    await act(async () => remove.click());
    expect(container.textContent).toContain("Cannot establish the draft owner's status");
    expect(other.load(selection.sessionFile)?.draft).toBe(selection.draft);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("confirms and coordinates deletion with another live frontend", async () => {
  const storage = memoryStorage();
  const current = createLocalDrafts(storage, "backend", "current");
  const other = createLocalDrafts(storage, "backend", "other");
  const channel = `draft-review-${crypto.randomUUID()}`;
  const coordinator = createDraftCoordinator(current, "current", new BroadcastChannel(channel));
  const owner = createDraftCoordinator(other, "other", new BroadcastChannel(channel));
  other.save(selection);
  let text = selection.draft;
  const attachments = ["image.png"];
  const unregister = registerDeletionDraft(selection.sessionFile, {
    pause: () => () => {},
    settle: async () => ({ text, attachments }),
    discardSaved: () => {
      text = "";
    },
  });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <frontendDraftsContext.Provider value={{ store: current, coordinator, restorable: true }}>
          <LocalDraftRecovery />
        </frontendDraftsContext.Provider>,
      ),
    );
    await act(async () => container.querySelector("button")?.click());
    const remove = [...container.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Delete saved draft"),
    );
    if (!remove) throw new Error("Missing draft deletion");
    await waitEnabled(remove);
    await act(async () => remove.click());
    expect(other.load(selection.sessionFile)?.draft).toBe(selection.draft);
    const confirm = [...document.querySelectorAll("button")].find(
      (button) => button.textContent === "Delete draft",
    );
    if (!confirm) throw new Error("Missing delete confirmation");
    await act(async () => {
      confirm.click();
      await vi.waitFor(() => expect(other.load(selection.sessionFile)).toBeNull());
    });
    expect(text).toBe("");
    expect(attachments).toEqual(["image.png"]);
    expect(container.textContent).not.toContain("Review saved local drafts");
  } finally {
    unregister();
    await act(async () => root.unmount());
    container.remove();
    coordinator.close();
    owner.close();
  }
});

it("preserves a remote draft changed and restored after confirmation opens", async () => {
  const storage = memoryStorage();
  const current = createLocalDrafts(storage, "backend", "current");
  const other = createLocalDrafts(storage, "backend", "other");
  const channel = `draft-review-${crypto.randomUUID()}`;
  const coordinator = createDraftCoordinator(current, "current", new BroadcastChannel(channel));
  const owner = createDraftCoordinator(other, "other", new BroadcastChannel(channel));
  other.save(selection);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <frontendDraftsContext.Provider value={{ store: current, coordinator, restorable: true }}>
          <LocalDraftRecovery />
        </frontendDraftsContext.Provider>,
      ),
    );
    await act(async () => container.querySelector("button")?.click());
    const remove = [...container.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Delete saved draft"),
    );
    if (!remove) throw new Error("Missing draft deletion");
    await waitEnabled(remove);
    await act(async () => remove.click());
    other.save({ ...selection, draft: "changed" });
    other.save(selection);
    const confirm = [...document.querySelectorAll("button")].find(
      (button) => button.textContent === "Delete draft",
    );
    if (!confirm) throw new Error("Missing delete confirmation");
    await act(async () => confirm.click());
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(document.body.textContent).toContain("The saved draft changed");
    });
    expect(other.load(selection.sessionFile)?.draft).toBe(selection.draft);
    const cancel = [...document.querySelectorAll("button")].find(
      (button) => button.textContent === "Cancel",
    );
    if (!cancel) throw new Error("Missing cancel button");
    await act(async () => cancel.click());
    const refresh = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Refresh saved drafts",
    );
    if (!refresh) throw new Error("Missing draft refresh");
    await act(async () => refresh.click());
    const refreshedRemove = [...container.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Delete saved draft"),
    );
    if (!refreshedRemove) throw new Error("Missing refreshed draft deletion");
    await waitEnabled(refreshedRemove);
    await act(async () => refreshedRemove.click());
    const refreshedConfirm = [...document.querySelectorAll("button")].find(
      (button) => button.textContent === "Delete draft",
    );
    if (!refreshedConfirm) throw new Error("Missing refreshed confirmation");
    await act(async () => {
      refreshedConfirm.click();
      await vi.waitFor(() => expect(other.load(selection.sessionFile)).toBeNull());
    });
  } finally {
    await act(async () => root.unmount());
    container.remove();
    coordinator.close();
    owner.close();
  }
});

it("cancels a remote deletion while the owner is settling its editor", async () => {
  const storage = memoryStorage();
  const current = createLocalDrafts(storage, "backend", "current");
  const other = createLocalDrafts(storage, "backend", "other");
  const channel = `draft-review-${crypto.randomUUID()}`;
  const coordinator = createDraftCoordinator(current, "current", new BroadcastChannel(channel));
  const owner = createDraftCoordinator(other, "other", new BroadcastChannel(channel));
  other.save(selection);
  let settle!: (value: { text: string; attachments: string[] }) => void;
  const pending = new Promise<{ text: string; attachments: string[] }>((resolve) => {
    settle = resolve;
  });
  const release = vi.fn();
  const pause = vi.fn(() => release);
  const discard = vi.fn();
  const unregister = registerDeletionDraft(selection.sessionFile, {
    pause,
    settle: () => pending,
    discardSaved: discard,
  });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <frontendDraftsContext.Provider value={{ store: current, coordinator, restorable: true }}>
          <LocalDraftRecovery />
        </frontendDraftsContext.Provider>,
      ),
    );
    await act(async () => container.querySelector("button")?.click());
    const remove = [...container.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Delete saved draft"),
    );
    if (!remove) throw new Error("Missing draft deletion");
    await waitEnabled(remove);
    await act(async () => remove.click());
    const confirm = [...document.querySelectorAll("button")].find(
      (button) => button.textContent === "Delete draft",
    );
    if (!confirm) throw new Error("Missing delete confirmation");
    await act(async () => {
      confirm.click();
      await vi.waitFor(() => expect(pause).toHaveBeenCalledOnce());
    });
    const cancel = [...document.querySelectorAll("button")].find(
      (button) => button.textContent === "Cancel",
    );
    if (!cancel) throw new Error("Missing cancel button");
    await act(async () => cancel.click());
    settle({ text: selection.draft, attachments: [] });
    await vi.waitFor(() => expect(release).toHaveBeenCalledOnce());
    expect(discard).not.toHaveBeenCalled();
    expect(other.load(selection.sessionFile)?.draft).toBe(selection.draft);
  } finally {
    unregister();
    await act(async () => root.unmount());
    container.remove();
    coordinator.close();
    owner.close();
  }
});

it("keeps a draft changed and restored while deletion is being confirmed", async () => {
  const storage = memoryStorage();
  const store = createLocalDrafts(storage, "backend", "current");
  store.save(selection);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <frontendDraftsContext.Provider value={{ store, restorable: true }}>
          <LocalDraftRecovery />
        </frontendDraftsContext.Provider>,
      ),
    );
    await act(async () => container.querySelector("button")?.click());
    const remove = [...container.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Delete saved draft"),
    );
    if (!remove) throw new Error("Missing draft deletion");
    await act(async () => remove.click());
    await act(async () => {
      store.save({ ...selection, draft: "changed" });
      store.save(selection);
    });
    const confirm = [...document.querySelectorAll("button")].find(
      (button) => button.textContent === "Delete draft",
    );
    if (!confirm) throw new Error("Missing delete confirmation");
    await act(async () => confirm.click());
    expect(document.body.textContent).toContain("The saved draft changed");
    expect(store.load(selection.sessionFile)?.draft).toBe(selection.draft);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("releases the editor and preserves the draft when pending deletion is canceled", async () => {
  const storage = memoryStorage();
  const store = createLocalDrafts(storage, "backend", "current");
  store.save(selection);
  let settle!: (value: { text: string; attachments: string[] }) => void;
  const pending = new Promise<{ text: string; attachments: string[] }>((resolve) => {
    settle = resolve;
  });
  const release = vi.fn();
  const unregister = registerDeletionDraft(selection.sessionFile, {
    pause: () => release,
    settle: () => pending,
    discardSaved: vi.fn(),
  });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <frontendDraftsContext.Provider value={{ store, restorable: true }}>
          <LocalDraftRecovery />
        </frontendDraftsContext.Provider>,
      ),
    );
    await act(async () => container.querySelector("button")?.click());
    const remove = [...container.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Delete saved draft"),
    );
    if (!remove) throw new Error("Missing draft deletion");
    await act(async () => remove.click());
    const confirm = [...document.querySelectorAll("button")].find(
      (button) => button.textContent === "Delete draft",
    );
    if (!confirm) throw new Error("Missing delete confirmation");
    await act(async () => confirm.click());
    const cancel = [...document.querySelectorAll("button")].find(
      (button) => button.textContent === "Cancel",
    );
    if (!cancel) throw new Error("Missing cancel button");
    await act(async () => cancel.click());
    expect(release).toHaveBeenCalledOnce();
    await act(async () => settle({ text: selection.draft, attachments: [] }));
    expect(store.load(selection.sessionFile)?.draft).toBe(selection.draft);
  } finally {
    unregister();
    await act(async () => root.unmount());
    container.remove();
  }
});

it("offers saved local text without replacing the current frontend's draft", async () => {
  const storage = memoryStorage();
  const old = createLocalDrafts(storage, "backend", "old");
  const current = createLocalDrafts(storage, "backend", "current");
  old.save(selection);
  current.save({ ...selection, draft: "current text" });
  createLocalDrafts(storage, "other backend", "old").save({ ...selection, draft: "other backend" });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <frontendDraftsContext.Provider value={{ store: current, restorable: false }}>
          <LocalDraftRecovery />
        </frontendDraftsContext.Provider>,
      ),
    );
    const show = [...container.querySelectorAll("button")].find((item) =>
      item.textContent?.includes("Review saved local drafts"),
    );
    if (!show) throw new Error("Missing local draft recovery");
    await act(async () => show.click());
    const editors = [...container.querySelectorAll("textarea")];
    expect(editors.map((editor) => editor.value)).toEqual(["old frontend text", "current text"]);
    expect(editors.every((editor) => editor.readOnly && Boolean(editor.labels?.length))).toBe(true);
    expect(current.load(selection.sessionFile)?.draft).toBe("current text");

    old.save({ ...selection, draft: "updated old text" });
    const refresh = [...container.querySelectorAll("button")].find(
      (item) => item.textContent === "Refresh saved drafts",
    );
    if (!refresh) throw new Error("Missing refresh control");
    const notify = vi.fn();
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    Object.defineProperty(document, "ariaNotify", { configurable: true, value: notify });
    await act(async () => refresh.click());
    expect(container.querySelector("textarea")?.value).toBe("updated old text");
    expect(notify).toHaveBeenLastCalledWith("Saved local drafts loaded: 2.");
    Reflect.deleteProperty(document, "ariaNotify");
    expect(current.load(selection.sessionFile)?.draft).toBe("current text");
    vi.spyOn(current, "list").mockImplementationOnce(() => {
      throw new Error("Storage blocked");
    });
    await act(async () => refresh.click());
    expect(container.textContent).toContain("Storage blocked");
    expect(container.querySelector("textarea")?.value).toBe("updated old text");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("reports storage errors and lets the user retry reading", async () => {
  const storage = memoryStorage();
  const store = createLocalDrafts(storage, "backend", "current");
  store.save(selection);
  const list = vi.spyOn(store, "list").mockImplementation(() => {
    throw new Error("Storage blocked");
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <frontendDraftsContext.Provider value={{ store, restorable: false }}>
          <LocalDraftRecovery />
        </frontendDraftsContext.Provider>,
      ),
    );
    expect(container.textContent).toContain("Storage blocked");
    const refresh = [...container.querySelectorAll("button")].find(
      (item) => item.textContent === "Retry local draft storage",
    );
    if (!refresh) throw new Error("Missing refresh control");
    const notify = vi.fn();
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    Object.defineProperty(document, "ariaNotify", { configurable: true, value: notify });
    refresh.focus();
    await act(async () => refresh.click());
    expect(notify).toHaveBeenCalledWith("Cannot refresh local drafts: Storage blocked");
    list.mockRestore();
    await act(async () => refresh.click());
    expect(notify).toHaveBeenLastCalledWith("Saved local drafts loaded: 1.");
    expect(document.activeElement?.textContent).toBe("Review saved local drafts");
    await act(async () => container.querySelector("button")?.click());
    expect(container.querySelector("textarea")?.value).toBe(selection.draft);
    expect(container.textContent).not.toContain("Storage blocked");
  } finally {
    Reflect.deleteProperty(document, "ariaNotify");
    await act(async () => root.unmount());
    container.remove();
  }
});
