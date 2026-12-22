// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { ProviderSetupState } from "contracts";
import { expect, it, vi } from "vite-plus/test";
import { announceForeground, isForeground } from "../../feedback/foreground-announcement";
import { toastForeground } from "../../feedback/foreground-toast";
import { setRemoteMode } from "../../platform/http";
import { loadProviderSetup, sendProviderAction } from "./provider-api";
import { ProviderSetupDialog } from "./provider-setup-dialog";

vi.mock("./provider-api", () => ({ loadProviderSetup: vi.fn(), sendProviderAction: vi.fn() }));
vi.mock("../../feedback/foreground-toast", () => ({ toastForeground: vi.fn(() => true) }));
vi.mock("../../feedback/foreground-announcement", () => ({
  announceForeground: vi.fn(),
  isForeground: vi.fn(() => true),
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function fixture(status: "complete" | "failed" = "complete"): ProviderSetupState {
  return {
    providers: [{ id: "one", name: "One", status: { configured: true }, methods: [] }],
    flow: {
      id: "finished",
      provider: "one",
      operation: "oauth",
      status,
      ...(status === "failed" ? { message: "Check permissions before retrying." } : {}),
      notices: [],
    },
  };
}

it.each([
  { delivered: true, status: "complete" as const, visible: false },
  { delivered: false, status: "complete" as const, visible: true },
  { delivered: true, status: "failed" as const, visible: false },
])(
  "reconciles a $status outcome when delivery is $delivered",
  async ({ delivered, status, visible }) => {
    const state = fixture(status);
    const invoke = vi.fn().mockResolvedValue(delivered);
    window.__TAURI__ = { core: { invoke } };
    vi.mocked(loadProviderSetup).mockImplementation(async () => structuredClone(state));
    vi.mocked(sendProviderAction).mockImplementation(async (action) => {
      if (action.type === "acknowledge" && state.flow?.id === action.id) state.flow = null;
    });

    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () => root.render(<ProviderSetupDialog />));
      const trigger = container.querySelector("button");
      if (!trigger) throw new Error("Missing provider setup");
      await act(async () => trigger.click());
      expect(invoke).toHaveBeenCalledWith("plugin:desktop|feedback_provider_presented", {
        operation: "finished",
      });
      expect(Boolean(document.querySelector('[aria-label="Provider operation"]'))).toBe(visible);
      if (status === "failed") {
        expect(
          document.querySelector('[aria-label="Provider setup details"]')?.textContent,
        ).toContain("One: Check permissions before retrying.");
      }
      expect(sendProviderAction).toHaveBeenCalledWith({ type: "acknowledge", id: "finished" });
      const close = [...document.querySelectorAll("button")].find(
        (item) => item.textContent === "Close",
      );
      if (!close) throw new Error("Missing close action");
      await act(async () => close.click());
      await act(async () => trigger.click());
      expect(document.querySelector('[aria-label="Provider operation"]')).toBeNull();
      expect(document.querySelector('[aria-label="Provider setup details"]')).toBeNull();
    } finally {
      await act(async () => root.unmount());
      container.remove();
      delete window.__TAURI__;
      vi.clearAllMocks();
    }
  },
);

it("keeps an outcome visible and reports an unavailable delivery check", async () => {
  window.__TAURI__ = { core: { invoke: vi.fn().mockRejectedValue(new Error("unavailable")) } };
  vi.mocked(loadProviderSetup).mockResolvedValue(fixture());
  vi.mocked(sendProviderAction).mockResolvedValue(undefined);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<ProviderSetupDialog />));
    const trigger = container.querySelector("button");
    if (!trigger) throw new Error("Missing provider setup");
    await act(async () => trigger.click());
    expect(document.body.textContent).toContain("Cannot check provider feedback delivery.");
    expect(document.body.textContent).toContain("One: Sign in — Complete.");
    expect(toastForeground).toHaveBeenCalledWith(
      "Cannot check provider feedback delivery. The outcome remains visible.",
      "error",
    );
    expect(announceForeground).not.toHaveBeenCalledWith(
      "Cannot check provider feedback delivery. The outcome remains visible.",
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
    delete window.__TAURI__;
    vi.clearAllMocks();
  }
});

it("announces remote provider outcomes without consulting Local desktop feedback", async () => {
  setRemoteMode(true);
  const invoke = vi.fn();
  window.__TAURI__ = { core: { invoke } };
  const state = fixture();
  vi.mocked(loadProviderSetup).mockImplementation(async () => structuredClone(state));
  vi.mocked(sendProviderAction).mockImplementation(async (action) => {
    if (action.type === "acknowledge") state.flow = null;
  });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<ProviderSetupDialog />));
    const trigger = container.querySelector("button")!;
    await act(async () => trigger.click());
    await vi.waitFor(() =>
      expect(toastForeground).toHaveBeenCalledWith("One: Sign in complete.", "info"),
    );
    expect(invoke).not.toHaveBeenCalledWith(
      "plugin:desktop|feedback_provider_presented",
      expect.anything(),
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
    delete window.__TAURI__;
    setRemoteMode(false);
    vi.clearAllMocks();
  }
});

it("presents a persistent delivery-check failure after an unfocused attempt", async () => {
  vi.useFakeTimers();
  window.__TAURI__ = { core: { invoke: vi.fn().mockRejectedValue(new Error("unavailable")) } };
  vi.mocked(loadProviderSetup).mockResolvedValue(fixture());
  vi.mocked(sendProviderAction).mockResolvedValue(undefined);
  vi.mocked(toastForeground).mockReturnValueOnce(false).mockReturnValueOnce(true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<ProviderSetupDialog />));
    const trigger = container.querySelector("button");
    if (!trigger) throw new Error("Missing provider setup");
    await act(async () => trigger.click());
    expect(toastForeground).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(toastForeground).toHaveBeenCalledTimes(2);
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(toastForeground).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    delete window.__TAURI__;
    vi.useRealTimers();
    vi.clearAllMocks();
  }
});

it("keeps actionable failure details until the dialog is foregrounded", async () => {
  const state = fixture("failed");
  window.__TAURI__ = { core: { invoke: vi.fn().mockResolvedValue(true) } };
  vi.mocked(isForeground).mockReturnValue(false);
  vi.mocked(loadProviderSetup).mockImplementation(async () => structuredClone(state));
  vi.mocked(sendProviderAction).mockImplementation(async (action) => {
    if (action.type === "acknowledge" && state.flow?.id === action.id) state.flow = null;
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<ProviderSetupDialog />));
    const trigger = container.querySelector("button");
    if (!trigger) throw new Error("Missing provider setup");
    await act(async () => trigger.click());
    expect(document.body.textContent).toContain("Check permissions before retrying.");
    expect(sendProviderAction).not.toHaveBeenCalledWith({ type: "acknowledge", id: "finished" });
    const close = [...document.querySelectorAll("button")].find(
      (item) => item.textContent === "Close",
    );
    if (!close) throw new Error("Missing close action");
    await act(async () => close.click());
    vi.mocked(isForeground).mockReturnValue(true);
    await act(async () => trigger.click());
    expect(document.body.textContent).toContain("Check permissions before retrying.");
    expect(sendProviderAction).toHaveBeenCalledWith({ type: "acknowledge", id: "finished" });
  } finally {
    await act(async () => root.unmount());
    container.remove();
    delete window.__TAURI__;
    vi.mocked(isForeground).mockReturnValue(true);
    vi.clearAllMocks();
  }
});

it("does not acknowledge a delivery check that finishes after the dialog closes", async () => {
  let resolve!: (value: boolean) => void;
  const pending = new Promise<boolean>((done) => {
    resolve = done;
  });
  const invoke = vi.fn().mockReturnValue(pending);
  window.__TAURI__ = { core: { invoke } };
  vi.mocked(loadProviderSetup).mockResolvedValue(fixture());
  vi.mocked(sendProviderAction).mockResolvedValue(undefined);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<ProviderSetupDialog />));
    const trigger = container.querySelector("button");
    if (!trigger) throw new Error("Missing provider setup");
    await act(async () => trigger.click());
    expect(invoke).toHaveBeenCalledWith("plugin:desktop|feedback_provider_presented", {
      operation: "finished",
    });
    const close = [...document.querySelectorAll("button")].find(
      (item) => item.textContent === "Close",
    );
    if (!close) throw new Error("Missing close action");
    await act(async () => close.click());
    await act(async () => resolve(true));
    expect(sendProviderAction).not.toHaveBeenCalledWith({ type: "acknowledge", id: "finished" });
  } finally {
    await act(async () => root.unmount());
    container.remove();
    delete window.__TAURI__;
    vi.clearAllMocks();
  }
});

it("does not clear a newer operation when a delivery check finishes late", async () => {
  const state = fixture();
  let resolve!: (value: boolean) => void;
  const pending = new Promise<boolean>((done) => {
    resolve = done;
  });
  const invoke = vi.fn().mockReturnValueOnce(pending);
  window.__TAURI__ = { core: { invoke } };
  vi.mocked(loadProviderSetup).mockImplementation(async () => structuredClone(state));
  vi.mocked(sendProviderAction).mockImplementation(async (action) => {
    if (action.type === "acknowledge" && state.flow?.id === action.id) state.flow = null;
    if (action.type === "refresh") return "complete";
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<ProviderSetupDialog />));
    const trigger = container.querySelector("button");
    if (!trigger) throw new Error("Missing provider setup");
    await act(async () => trigger.click());
    expect(invoke).toHaveBeenCalledWith("plugin:desktop|feedback_provider_presented", {
      operation: "finished",
    });
    state.flow = {
      id: "newer",
      provider: "one",
      operation: "oauth",
      status: "working",
      notices: [],
    };
    await act(async () => resolve(true));
    expect(state.flow?.id).toBe("newer");
    const refresh = [...document.querySelectorAll("button")].find(
      (item) => item.textContent === "Refresh providers",
    );
    if (!refresh) throw new Error("Missing refresh action");
    await act(async () => refresh.click());
    expect(document.body.textContent).toContain("One: Sign in — In progress.");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    delete window.__TAURI__;
    vi.clearAllMocks();
  }
});
