// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { createLocalDrafts } from "./local-drafts";
import { frontendDraftsContext } from "./frontend-drafts";
import { LocalDraftRecovery } from "./local-draft-recovery";
import { memoryStorage } from "../../test-support/memory-storage";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const selection = {
  cwd: "C:\\project",
  sessionFile: "C:\\missing.jsonl",
  persistence: "unpersisted" as const,
  draft: "old frontend text",
};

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
