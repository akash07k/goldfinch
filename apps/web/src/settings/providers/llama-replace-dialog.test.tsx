// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { LlamaRecoveryState } from "contracts";
import { expect, it, vi } from "vite-plus/test";
import { loadLlamaRecovery, sendLlamaRecovery } from "./llama-recovery-api";
import { LlamaRecoveryDialog } from "./llama-recovery-dialog";

vi.mock("./llama-recovery-api", () => ({
  loadLlamaRecovery: vi.fn(),
  sendLlamaRecovery: vi.fn(),
}));
vi.mock("../../feedback/foreground-announcement", () => ({
  announceForeground: vi.fn(),
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function button(name: string, root: ParentNode = document) {
  const found = [...root.querySelectorAll("button")].find((item) => item.textContent === name);
  if (!found) throw new Error(`Missing ${name}`);
  return found;
}

function nestedDialog() {
  const dialog = [...document.querySelectorAll('[role="dialog"]')].at(-1);
  if (!dialog) throw new Error("Missing dialog");
  return dialog;
}

it("offers cancel, keep, and replace choices for other loaded models", async () => {
  const state: LlamaRecoveryState = {
    status: "ready",
    router: "http://127.0.0.1:1234",
    models: [
      { id: "old", status: "sleeping" },
      { id: "new", status: "unloaded" },
    ],
  };
  vi.mocked(loadLlamaRecovery).mockResolvedValue(state);
  vi.mocked(sendLlamaRecovery).mockResolvedValue(state);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<LlamaRecoveryDialog />));
    await act(async () => button("Manage llama.cpp models").click());
    const select = document.querySelector<HTMLSelectElement>("#llama-recovery-model");
    if (!select) throw new Error("Missing model selector");
    await act(async () => {
      select.value = "new";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const opener = button("Load selected model");
    opener.focus();
    await act(async () => opener.click());
    let dialog = nestedDialog();
    expect(dialog.textContent).toContain("old");
    expect(dialog.textContent).toContain("may interrupt conversations");
    expect(document.activeElement).toBe(button("Cancel", dialog));
    await act(async () => button("Cancel", dialog).click());
    expect(document.activeElement).toBe(opener);
    expect(sendLlamaRecovery).not.toHaveBeenCalled();
    await act(async () => opener.click());
    dialog = nestedDialog();
    await act(async () => button("Keep loaded and load", dialog).click());
    expect(sendLlamaRecovery).toHaveBeenLastCalledWith({
      type: "load",
      modelId: "new",
      mode: "keep",
      loadedModels: ["old"],
    });
    await act(async () => opener.click());
    dialog = nestedDialog();
    await act(async () => button("Unload all and load", dialog).click());
    expect(sendLlamaRecovery).toHaveBeenLastCalledWith({
      type: "load",
      modelId: "new",
      mode: "replace",
      loadedModels: ["old"],
    });
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.resetAllMocks();
  }
});

it("requires a router check and confirmation before restoring", async () => {
  let state: LlamaRecoveryState = {
    status: "uncertain",
    router: "http://127.0.0.1:1234",
    models: [{ id: "old", status: "unloaded" }],
    restoreModels: ["old"],
  };
  vi.mocked(loadLlamaRecovery).mockImplementation(async () => structuredClone(state));
  vi.mocked(sendLlamaRecovery).mockImplementation(async (action) => {
    if (action.type === "list") state = { ...state, status: "ready" };
    if (action.type === "restore")
      state = {
        ...state,
        status: "complete",
        restoreModels: [],
        restoreResults: [{ id: "old", status: "restored" }],
      };
    return structuredClone(state);
  });

  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<LlamaRecoveryDialog />));
    await act(async () => button("Manage llama.cpp models").click());
    expect(button("Restore previously loaded models").getAttribute("aria-disabled")).toBe("true");
    await act(async () => button("Check router models").click());
    const restore = button("Restore previously loaded models");
    await act(async () => restore.click());
    let dialog = nestedDialog();
    expect(document.activeElement).toBe(button("Cancel", dialog));
    expect(sendLlamaRecovery).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "restore" }),
    );
    await act(async () => button("Cancel", dialog).click());
    expect(document.activeElement).toBe(restore);
    await act(async () => restore.click());
    dialog = nestedDialog();
    await act(async () => button("Confirm restoration", dialog).click());
    expect(sendLlamaRecovery).toHaveBeenLastCalledWith({ type: "restore", modelIds: ["old"] });
    expect(document.body.textContent).toContain("old: restored");
    expect(document.activeElement).toBe(button("Load or unload selected model"));
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.resetAllMocks();
  }
});

it("offers cancellation for an active load without claiming the router stopped", async () => {
  const state: LlamaRecoveryState = {
    status: "loading",
    operationId: "load-1",
    models: [{ id: "new", status: "unloaded" }],
    modelId: "new",
    progress: 0.3,
  };
  vi.mocked(loadLlamaRecovery).mockResolvedValue(state);
  vi.mocked(sendLlamaRecovery).mockResolvedValue({
    ...state,
    status: "canceling",
    message: "Requesting model operation cancellation.",
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<LlamaRecoveryDialog />));
    await act(async () => button("Manage llama.cpp models").click());
    expect(document.querySelector("progress")?.value).toBe(0.3);
    await act(async () => button("Cancel load").click());
    expect(sendLlamaRecovery).toHaveBeenLastCalledWith({
      type: "cancel",
      operationId: "load-1",
    });
    expect(document.body.textContent).toContain("Requesting model operation cancellation.");
    expect(document.activeElement).toBe(button("Load or unload selected model"));
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.resetAllMocks();
  }
});
