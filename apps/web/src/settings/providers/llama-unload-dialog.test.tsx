// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { LlamaRecoveryState } from "contracts";
import { expect, it, vi } from "vite-plus/test";
import { announceForeground } from "../../feedback/foreground-announcement";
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

it("confirms the selected model, supports Cancel and Escape, and announces unloading", async () => {
  let state: LlamaRecoveryState = {
    status: "ready",
    router: "http://127.0.0.1:1234",
    models: [{ id: "fixture", status: "loaded" }],
  };
  vi.mocked(loadLlamaRecovery).mockImplementation(async () => structuredClone(state));
  vi.mocked(sendLlamaRecovery).mockImplementation(async (action) => {
    if (action.type === "unload")
      state = { ...state, status: "unloading", modelId: action.modelId };
    return structuredClone(state);
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<LlamaRecoveryDialog />));
    await act(async () => button("Manage llama.cpp models").click());
    const select = document.querySelector<HTMLSelectElement>("#llama-recovery-model");
    if (!select) throw new Error("Missing router model selector");
    await act(async () => {
      select.value = "fixture";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const opener = button("Unload selected model");
    opener.focus();
    await act(async () => opener.click());
    let dialogs = [...document.querySelectorAll('[role="dialog"]')];
    expect(dialogs).toHaveLength(2);
    expect(dialogs[1].textContent).toContain("Unload fixture?");
    expect(dialogs[1].textContent).toContain("Conversations using this model may be interrupted.");
    expect(document.activeElement).toBe(button("Cancel", dialogs[1]));
    expect(sendLlamaRecovery).not.toHaveBeenCalled();
    await act(async () =>
      button("Cancel", dialogs[1]).dispatchEvent(
        new KeyboardEvent("keydown", { key: "c", altKey: true, bubbles: true, cancelable: true }),
      ),
    );
    expect(document.activeElement).toBe(opener);
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
    await act(async () => opener.click());
    dialogs = [...document.querySelectorAll('[role="dialog"]')];
    await act(async () =>
      button("Cancel", dialogs[1]).dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      ),
    );
    expect(document.activeElement).toBe(opener);
    expect(sendLlamaRecovery).not.toHaveBeenCalled();
    await act(async () => opener.click());
    dialogs = [...document.querySelectorAll('[role="dialog"]')];
    await act(async () => button("Confirm unload", dialogs[1]).click());
    expect(sendLlamaRecovery).toHaveBeenCalledExactlyOnceWith({
      type: "unload",
      modelId: "fixture",
    });
    expect(announceForeground).toHaveBeenCalledWith(
      "Unloading model. Closing this dialog does not stop the router operation.",
    );
    expect(document.activeElement).toBe(opener);
    expect(document.body.textContent).toContain("check the router before retrying");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.resetAllMocks();
  }
});

it("allows a catalog refresh when the router has no loaded models", async () => {
  const state: LlamaRecoveryState = {
    status: "ready",
    router: "http://127.0.0.1:1234",
    models: [{ id: "fixture", status: "unloaded" }],
  };
  vi.mocked(loadLlamaRecovery).mockResolvedValue(state);
  vi.mocked(sendLlamaRecovery).mockResolvedValue({ ...state, status: "refreshing" });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<LlamaRecoveryDialog />));
    await act(async () => button("Manage llama.cpp models").click());
    await act(async () => button("Refresh Pi catalog").click());
    expect(sendLlamaRecovery).toHaveBeenCalledExactlyOnceWith({ type: "refresh" });
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.resetAllMocks();
  }
});

it("offers catalog refresh after rechecking an unknown unload outcome", async () => {
  let state: LlamaRecoveryState = {
    status: "uncertain",
    router: "http://127.0.0.1:1234",
    modelId: "fixture",
    models: [{ id: "fixture", status: "loaded" }],
    message: "The unload outcome is unknown. Check the router before retrying.",
  };
  vi.mocked(loadLlamaRecovery).mockImplementation(async () => structuredClone(state));
  vi.mocked(sendLlamaRecovery).mockImplementation(async (action) => {
    if (action.type === "list") {
      state = {
        status: "ready",
        router: "http://127.0.0.1:1234",
        models: [],
        message: "Router model list updated. The earlier model operation may still be running.",
      };
    } else if (action.type === "refresh") {
      state = { ...state, status: "refreshing" };
    }
    return structuredClone(state);
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<LlamaRecoveryDialog />));
    await act(async () => button("Manage llama.cpp models").click());
    expect(button("Refresh Pi catalog").getAttribute("aria-disabled")).toBe("true");
    await act(async () => button("Check router models").click());
    expect(document.body.textContent).toContain("The router returned no models.");
    expect(document.body.textContent).toContain("earlier model operation may still be running");
    await act(async () => button("Refresh Pi catalog").click());
    expect(sendLlamaRecovery).toHaveBeenLastCalledWith({ type: "refresh" });
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.resetAllMocks();
  }
});

it("switches one model action between load and unload without losing focus", async () => {
  let state: LlamaRecoveryState = {
    status: "ready",
    router: "http://127.0.0.1:1234",
    models: [
      { id: "fixture", status: "unloaded" },
      { id: "sleeping", status: "sleeping" },
    ],
  };
  vi.mocked(loadLlamaRecovery).mockImplementation(async () => structuredClone(state));
  vi.mocked(sendLlamaRecovery).mockImplementation(async (action) => {
    if (action.type === "load" || action.type === "unload") {
      state = {
        ...state,
        status: "complete",
        models: [{ id: "fixture", status: action.type === "load" ? "loaded" : "unloaded" }],
      };
    }
    return structuredClone(state);
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<LlamaRecoveryDialog />));
    await act(async () => button("Manage llama.cpp models").click());
    const select = document.querySelector<HTMLSelectElement>("#llama-recovery-model");
    if (!select) throw new Error("Missing router model selector");
    await act(async () => {
      select.value = "sleeping";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(button("Unload selected model")).toBeTruthy();
    await act(async () => {
      select.value = "fixture";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const action = button("Load selected model");
    expect(
      [...document.querySelectorAll("button")].filter((item) =>
        /^(Load|Unload) selected model$/.test(item.textContent ?? ""),
      ),
    ).toEqual([action]);
    action.focus();
    await act(async () => action.click());
    const choice = [...document.querySelectorAll('[role="dialog"]')].at(-1);
    if (!choice) throw new Error("Missing model choice");
    await act(async () => button("Keep loaded and load", choice).click());
    expect(button("Unload selected model")).toBe(action);
    expect(document.activeElement).toBe(action);
    await act(async () => action.click());
    const dialogs = [...document.querySelectorAll('[role="dialog"]')];
    await act(async () => button("Confirm unload", dialogs[1]).click());
    expect(button("Load selected model")).toBe(action);
    expect(document.activeElement).toBe(action);
    expect(vi.mocked(sendLlamaRecovery).mock.calls.map(([request]) => request.type)).toEqual([
      "load",
      "unload",
    ]);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.resetAllMocks();
  }
});
