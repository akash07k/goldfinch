// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";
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
    expect(button.disabled).toBe(false);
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

it("returns focus to notifications if the delete trigger becomes disabled", async () => {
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
    remove.disabled = true;
    const cancel = [...document.querySelectorAll("button")].find(
      (button) => button.textContent === "Cancel",
    );
    if (!cancel) throw new Error("Missing cancel button");
    await act(async () => cancel.click());
    await vi.waitFor(() => expect(document.activeElement).toBe(notifications));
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

