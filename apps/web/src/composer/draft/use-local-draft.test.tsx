// @vitest-environment happy-dom
import { act, useRef } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import type { ConversationSelection } from "contracts";
import { memoryStorage } from "../../test-support/memory-storage";
import { frontendDraftsContext } from "./frontend-drafts";
import { createLocalDrafts } from "./local-drafts";
import { useLocalDraft } from "./use-local-draft";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const selection: ConversationSelection = {
  cwd: "C:\\project",
  sessionFile: "C:\\project\\one.jsonl",
  persistence: "persisted",
  draft: "old backend draft",
};

async function renderDraft(store: ReturnType<typeof createLocalDrafts>) {
  const container = document.createElement("div");
  const root = createRoot(container);
  let result!: ReturnType<typeof useLocalDraft>;
  function Probe() {
    const editor = useRef<HTMLTextAreaElement>(null);
    const latest = useRef("");
    const revision = useRef(0);
    result = useLocalDraft(selection, editor, latest, revision);
    return result.recovery;
  }
  await act(async () =>
    root.render(
      <frontendDraftsContext.Provider value={{ store, restorable: true }}>
        <Probe />
      </frontendDraftsContext.Provider>,
    ),
  );
  return { container, root, current: () => result };
}

it("loads and saves only the current frontend's local draft", async () => {
  const storage = memoryStorage();
  const local = createLocalDrafts(storage, "backend", "first");
  const other = createLocalDrafts(storage, "backend", "second");
  local.save({ ...selection, draft: "local draft" });
  other.save({ ...selection, draft: "other draft" });
  const { root, current } = await renderDraft(local);
  try {
    expect(current().text).toBe("local draft");
    await act(async () => current().writer.update("edited locally"));
    expect(local.load(selection.sessionFile)?.draft).toBe("edited locally");
    expect(other.load(selection.sessionFile)?.draft).toBe("other draft");
  } finally {
    await act(async () => root.unmount());
  }
});

it("does not restore an old backend draft when no local draft exists", async () => {
  const local = createLocalDrafts(memoryStorage(), "backend", "first");
  const { root, current } = await renderDraft(local);
  try {
    expect(current().text).toBe("");
  } finally {
    await act(async () => root.unmount());
  }
});

it("blocks writes after a load error until the existing draft can be read", async () => {
  const storage = memoryStorage();
  const local = createLocalDrafts(storage, "backend", "first");
  local.save({ ...selection, draft: "preserve me" });
  const get = vi.spyOn(storage, "getItem").mockImplementation(() => {
    throw new Error("Storage blocked");
  });
  const { container, root, current } = await renderDraft(local);
  try {
    expect(current().reconciling).toBe(true);
    expect(container.textContent).toContain("Storage blocked");
    expect(() => current().writer.update("replacement")).toThrow(/cannot load/i);
    await expect(current().writer.flush()).rejects.toThrow(/cannot load/i);
    get.mockRestore();
    await act(async () => container.querySelector("button")?.click());
    expect(current().reconciling).toBe(false);
    expect(current().text).toBe("preserve me");
    expect(local.load(selection.sessionFile)?.draft).toBe("preserve me");
  } finally {
    get.mockRestore();
    await act(async () => root.unmount());
  }
});
