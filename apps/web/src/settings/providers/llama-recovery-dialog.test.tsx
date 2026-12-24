// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { LlamaRecoveryState, ProviderSetupState } from "contracts";
import { expect, it, vi } from "vite-plus/test";
import { ConversationStartupRecovery } from "../../conversation/conversation-startup-recovery";
import { announceForeground } from "../../feedback/foreground-announcement";
import { HttpError } from "../../platform/http";
import { loadLlamaRecovery, sendLlamaRecovery } from "./llama-recovery-api";
import { LlamaRecoveryDialog } from "./llama-recovery-dialog";
import { loadProviderSetup, sendProviderAction } from "./provider-api";
import { ProviderSetupDialog } from "./provider-setup-dialog";

vi.mock("./llama-recovery-api", () => ({
  loadLlamaRecovery: vi.fn(),
  sendLlamaRecovery: vi.fn(),
}));
vi.mock("./provider-api", () => ({ loadProviderSetup: vi.fn(), sendProviderAction: vi.fn() }));
vi.mock("../../feedback/foreground-announcement", () => ({
  announceForeground: vi.fn(),
  isForeground: () => true,
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function button(name: string, root: ParentNode = document) {
  const found = [...root.querySelectorAll("button")].find((item) => item.textContent === name);
  if (!found) throw new Error(`Missing ${name}`);
  return found;
}

function recoveryFixture() {
  let state: LlamaRecoveryState = { status: "idle", models: [] };
  vi.mocked(loadLlamaRecovery).mockImplementation(async () => structuredClone(state));
  vi.mocked(sendLlamaRecovery).mockImplementation(async (action) => {
    if (action.type === "list") {
      state = {
        status: "ready",
        router: "http://127.0.0.1:1234",
        models: [{ id: "fixture", status: "unloaded" }],
        message: "Router model list updated.",
      };
    } else if (action.type === "load") {
      state = {
        ...state,
        status: "loading",
        modelId: action.modelId,
      };
      delete state.message;
    }
    return structuredClone(state);
  });
  return {
    complete() {
      state = {
        ...state,
        status: "complete",
        models: [{ id: "fixture", status: "loaded" }],
        message: "Model loaded and Pi's llama.cpp model catalog refreshed.",
      };
    },
  };
}

it("offers recovery from startup, preserves the active load across dismissal, and announces the result", async () => {
  vi.useFakeTimers();
  const fixture = recoveryFixture();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const retry = vi.fn();
  try {
    await act(async () =>
      root.render(
        <ConversationStartupRecovery
          connected
          loading={false}
          error=""
          failed
          working={false}
          canRetry={false}
          onRestore={() => {}}
          onStartNew={() => {}}
          onRetry={retry}
        />,
      ),
    );
    const opener = button("Manage llama.cpp models");
    opener.focus();
    await act(async () => opener.click());
    expect(sendLlamaRecovery).not.toHaveBeenCalled();
    expect(document.activeElement?.textContent).toBe("Manage llama.cpp models");
    await act(async () => button("Check router models").click());
    expect(announceForeground).toHaveBeenCalledWith("Router model list updated.");
    const select = document.querySelector<HTMLSelectElement>("#llama-recovery-model");
    if (!select) throw new Error("Missing router model selector");
    await act(async () => {
      select.value = "fixture";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => button("Load selected model").click());
    expect(sendLlamaRecovery).toHaveBeenLastCalledWith({ type: "load", modelId: "fixture" });
    expect(announceForeground).toHaveBeenCalledWith(
      "Loading model. Closing this dialog does not stop the router operation.",
    );
    const dialog = document.querySelector('[role="dialog"]');
    if (!dialog) throw new Error("Missing recovery dialog");
    await act(async () => button("Close", dialog).click());
    expect(document.activeElement).toBe(opener);
    await act(async () => opener.click());
    expect(document.body.textContent).toContain("Closing this dialog does not stop");
    fixture.complete();
    await act(async () => vi.advanceTimersByTimeAsync(1100));
    expect(document.body.textContent).toContain(
      "Model loaded and Pi's llama.cpp model catalog refreshed.",
    );
    expect(announceForeground).toHaveBeenCalledWith(
      "Model loaded and Pi's llama.cpp model catalog refreshed.",
    );
    expect(
      vi
        .mocked(announceForeground)
        .mock.calls.filter(([message]) =>
          message.includes("Model loaded and Pi's llama.cpp model catalog refreshed."),
        ),
    ).toHaveLength(1);
    expect(retry).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.clearAllMocks();
  }
});

it("opens the same recovery interface from llama.cpp provider setup", async () => {
  recoveryFixture();
  const providers: ProviderSetupState = {
    providers: [{ id: "llama.cpp", name: "llama.cpp", status: { configured: true }, methods: [] }],
    flow: null,
  };
  vi.mocked(loadProviderSetup).mockResolvedValue(providers);
  vi.mocked(sendProviderAction).mockResolvedValue("complete");
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<ProviderSetupDialog />));
    await act(async () => button("Provider management").click());
    await act(async () => button("Add provider").click());
    const select = document.querySelector<HTMLSelectElement>("#provider-selection");
    if (!select) throw new Error("Missing provider selector");
    await act(async () => {
      select.value = "llama.cpp";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });

    const opener = button("Manage llama.cpp models");
    opener.focus();
    await act(async () => opener.click());
    const dialogs = [...document.querySelectorAll('[role="dialog"]')];
    expect(dialogs).toHaveLength(2);
    expect(dialogs[1].textContent).toContain("Check router models");
    expect(sendLlamaRecovery).not.toHaveBeenCalled();
    await act(async () =>
      button("Close", dialogs[1]).dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      ),
    );
    expect(document.activeElement).toBe(opener);
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Provider management");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  }
});

it("keeps search focusable while busy and announces a dismissed restoration", async () => {
  let release!: (state: LlamaRecoveryState) => void;
  const failed: LlamaRecoveryState = { status: "failed", models: [], restoreModels: ["fixture"] };
  vi.mocked(loadLlamaRecovery).mockResolvedValue(failed);
  vi.mocked(sendLlamaRecovery)
    .mockReturnValueOnce(new Promise((resolve) => (release = resolve)))
    .mockResolvedValueOnce({ status: "idle", models: [] });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<LlamaRecoveryDialog />));
    await act(async () => button("Manage llama.cpp models").click());
    const input = document.querySelector<HTMLInputElement>("#llama-search")!;
    await act(async () => {
      Reflect.set(HTMLInputElement.prototype, "value", "qwen", input);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    input.focus();
    await act(async () => input.form!.requestSubmit());
    expect(input.readOnly).toBe(true);
    expect(input.disabled).toBe(false);
    expect(document.activeElement).toBe(input);
    await act(async () => release(failed));
    await act(async () => button("Do not restore").click());
    expect(announceForeground).toHaveBeenCalledWith("Restoration dismissed.");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  }
});

it("does not re-announce an earlier completion, keeps the select enabled and focus on cancel", async () => {
  vi.useFakeTimers();
  const models = [{ id: "fixture", status: "unloaded" as const }];
  let state: LlamaRecoveryState = { status: "complete", models, message: "Model loaded." };
  vi.mocked(loadLlamaRecovery).mockImplementation(async () => structuredClone(state));
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<LlamaRecoveryDialog />));
    await act(async () => button("Manage llama.cpp models").click());
    expect(document.body.textContent).toContain("Model loaded.");
    expect(announceForeground).not.toHaveBeenCalled();

    const select = document.querySelector<HTMLSelectElement>("#llama-recovery-model")!;
    select.focus();
    state = { status: "loading", models, operationId: "one", modelId: "fixture" };
    await act(async () => vi.advanceTimersByTimeAsync(1100));
    expect(select.disabled).toBe(false);
    expect(document.activeElement).toBe(select);

    button("Cancel load").focus();
    state = { status: "complete", models, message: "Model loaded again." };
    await act(async () => vi.advanceTimersByTimeAsync(1100));
    expect(announceForeground).toHaveBeenCalledWith("Model loaded again.");
    expect(document.activeElement?.textContent).toBe("Load or unload selected model");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.resetAllMocks();
  }
});

it("keeps a failed action's message after later status checks", async () => {
  vi.useFakeTimers();
  recoveryFixture();
  vi.mocked(sendLlamaRecovery).mockRejectedValue(new Error("busy"));
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<LlamaRecoveryDialog />));
    await act(async () => button("Manage llama.cpp models").click());
    await act(async () => button("Check router models").click());
    await act(async () => vi.advanceTimersByTimeAsync(1100));
    expect(document.body.textContent).toContain("Cannot start the operation.");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.resetAllMocks();
  }
});

it("shows why the backend rejected an action", async () => {
  vi.useFakeTimers();
  recoveryFixture();
  vi.mocked(sendLlamaRecovery).mockRejectedValue(
    new HttpError("Unload a model first.", 409, "llama-action-rejected"),
  );
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<LlamaRecoveryDialog />));
    await act(async () => button("Manage llama.cpp models").click());
    await act(async () => button("Check router models").click());
    expect(announceForeground).toHaveBeenCalledWith("Unload a model first.");
    expect(document.body.textContent).toContain("Unload a model first.");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.resetAllMocks();
  }
});

it("ignores an older poll after a recovery action", async () => {
  vi.useFakeTimers();
  let resolveDelayed!: (state: LlamaRecoveryState) => void;
  const delayed = new Promise<LlamaRecoveryState>((resolve) => {
    resolveDelayed = resolve;
  });
  const idle: LlamaRecoveryState = { status: "idle", models: [] };
  const ready: LlamaRecoveryState = {
    status: "ready",
    models: [{ id: "fixture", status: "unloaded" }],
    message: "Router model list updated.",
  };
  vi.mocked(loadLlamaRecovery)
    .mockResolvedValueOnce(idle)
    .mockImplementationOnce(() => delayed)
    .mockResolvedValue(ready);
  vi.mocked(sendLlamaRecovery).mockResolvedValue(ready);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<LlamaRecoveryDialog />));
    await act(async () => button("Manage llama.cpp models").click());
    await act(async () => vi.advanceTimersByTimeAsync(1100));
    await act(async () => button("Check router models").click());
    await act(async () => resolveDelayed(idle));
    expect(document.querySelector<HTMLSelectElement>("#llama-recovery-model")).not.toBeNull();
    expect(document.body.textContent).toContain("fixture (unloaded)");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.resetAllMocks();
  }
});
