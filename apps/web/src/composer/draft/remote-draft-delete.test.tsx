// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { announceForeground } from "../../feedback/foreground-announcement";
import { memoryStorage } from "../../test-support/memory-storage";
import type { createDraftCoordinator } from "./draft-coordination";
import { frontendDraftsContext } from "./frontend-drafts";
import { LocalDraftRecovery } from "./local-draft-recovery";
import { createLocalDrafts } from "./local-drafts";

vi.mock("../../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("keeps focus on the draft when its owner is checked again", async () => {
  const storage = memoryStorage();
  const current = createLocalDrafts(storage, "backend", "current");
  createLocalDrafts(storage, "backend", "other").save({
    cwd: "C:\\project",
    sessionFile: "C:\\missing.jsonl",
    persistence: "unpersisted",
    draft: "other text",
  });
  const capture = vi
    .fn()
    .mockRejectedValueOnce(new Error("No answer"))
    .mockReturnValue(new Promise(() => {}));
  const coordinator = { capture } as unknown as ReturnType<typeof createDraftCoordinator>;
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
    // Opening the list must not announce once per saved draft.
    expect(announceForeground).not.toHaveBeenCalledWith("Checking draft owner...");
    const retry = container.querySelector<HTMLButtonElement>(
      '[aria-label="Retry draft owner for saved draft 1"]',
    );
    if (!retry) throw new Error("Missing owner retry");
    retry.focus();
    await act(async () => retry.click());
    expect(announceForeground).toHaveBeenCalledWith("Checking draft owner...");
    expect(retry.isConnected).toBe(false);
    expect(document.activeElement?.textContent).toBe("Delete saved draft");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
