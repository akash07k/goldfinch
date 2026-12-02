// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { LlamaRecoveryState } from "contracts";
import { expect, it, vi } from "vite-plus/test";
import { loadLlamaRecovery, sendLlamaRecovery } from "./llama-recovery-api";
import { LlamaRecoveryDialog } from "./llama-recovery-dialog";
import { announceForeground } from "../../feedback/foreground-announcement";

vi.mock("./llama-recovery-api", () => ({
  loadLlamaRecovery: vi.fn(),
  sendLlamaRecovery: vi.fn(),
}));
vi.mock("../../feedback/foreground-announcement", () => ({
  announceForeground: vi.fn(),
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function button(name: string) {
  const found = [...document.querySelectorAll("button")].find((item) => item.textContent === name);
  if (!found) throw new Error(`Missing ${name}`);
  return found;
}

it("searches and inspects a gated model only after explicit actions", async () => {
  let state: LlamaRecoveryState = {
    status: "ready",
    router: "http://127.0.0.1:1234",
    models: [],
  };
  vi.mocked(loadLlamaRecovery).mockImplementation(async () => structuredClone(state));
  vi.mocked(sendLlamaRecovery).mockImplementation(async (action) => {
    if (action.type === "search") {
      state = {
        ...state,
        status: "complete",
        searchResults: [{ id: "owner/model", downloads: 42 }],
        message: "Hugging Face search complete.",
      };
    } else if (action.type === "details") {
      state = {
        ...state,
        details: {
          id: action.modelId,
          gated: "manual",
          quantizations: [{ name: "Q4_K_M", size: 1024 }],
        },
        message: "Hugging Face model details loaded.",
      };
    } else if (action.type === "download") {
      state = { ...state, status: "downloading", progress: 0.4, operationId: "download-1" };
    } else if (action.type === "cancel") {
      state = {
        ...state,
        status: "canceling",
        message: "Requesting model operation cancellation.",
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
    expect(sendLlamaRecovery).not.toHaveBeenCalled();
    const input = document.querySelector<HTMLInputElement>("#llama-search");
    if (!input) throw new Error("Missing search input");
    await act(async () => {
      Reflect.set(HTMLInputElement.prototype, "value", "model", input);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => button("Search models").click());
    expect(sendLlamaRecovery).toHaveBeenLastCalledWith({ type: "search", query: "model" });
    expect(announceForeground).toHaveBeenCalledWith("Hugging Face search complete. 1 model found.");
    const select = document.querySelector<HTMLSelectElement>("#llama-search-model");
    if (!select) throw new Error("Missing search results");
    await act(async () => {
      select.value = "owner/model";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => button("Inspect selected model").click());
    expect(sendLlamaRecovery).toHaveBeenLastCalledWith({ type: "details", modelId: "owner/model" });
    expect(document.body.textContent).toContain("This model is gated");
    expect(document.body.textContent).toContain("Q4_K_M (1024 bytes)");
    expect(button("Download selected model").getAttribute("aria-disabled")).toBe("true");
    const quantization = document.querySelector<HTMLSelectElement>("#llama-quantization");
    if (!quantization) throw new Error("Missing quantization selector");
    await act(async () => {
      quantization.value = "Q4_K_M";
      quantization.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => button("Download selected model").click());
    expect(sendLlamaRecovery).toHaveBeenLastCalledWith({
      type: "download",
      modelId: "owner/model",
      quantization: "Q4_K_M",
    });
    expect(document.querySelector("progress")?.value).toBe(0.4);
    await act(async () => button("Cancel download").click());
    expect(sendLlamaRecovery).toHaveBeenLastCalledWith({
      type: "cancel",
      operationId: "download-1",
    });
    expect(document.body.textContent).toContain("Requesting model operation cancellation.");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  }
});

it("reports an empty Hugging Face search result", async () => {
  vi.mocked(loadLlamaRecovery).mockResolvedValue({
    status: "ready",
    router: "http://127.0.0.1:1234",
    models: [],
  });
  vi.mocked(sendLlamaRecovery).mockResolvedValue({
    status: "complete",
    router: "http://127.0.0.1:1234",
    models: [],
    searchResults: [],
    message: "Hugging Face search complete.",
  });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<LlamaRecoveryDialog />));
    await act(async () => button("Manage llama.cpp models").click());
    const input = document.querySelector<HTMLInputElement>("#llama-search")!;
    await act(async () => {
      Reflect.set(HTMLInputElement.prototype, "value", "missing", input);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => button("Search models").click());
    expect(announceForeground).toHaveBeenCalledWith(
      "Hugging Face search complete. No models found.",
    );
    expect(document.body.textContent).toContain("No models found.");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  }
});
