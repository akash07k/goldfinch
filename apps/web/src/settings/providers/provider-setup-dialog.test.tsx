// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { ProviderSetupState } from "contracts";
import { expect, it, vi } from "vite-plus/test";
import { toastForeground } from "../../feedback/foreground-toast";
import { HttpError } from "../../platform/http";
import { hasDesktop, openProviderUrl } from "../../platform/platform";
import { loadProviderSetup, sendProviderAction } from "./provider-api";
import { ProviderSetupDialog } from "./provider-setup-dialog";

vi.mock("./provider-api", () => ({ loadProviderSetup: vi.fn(), sendProviderAction: vi.fn() }));
vi.mock("../../platform/platform", () => ({
  hasDesktop: vi.fn().mockReturnValue(false),
  openProviderUrl: vi.fn().mockResolvedValue(undefined),
  providerFeedbackPresented: vi.fn().mockResolvedValue(false),
}));
vi.mock("../../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const outcomeCount = () =>
  vi.mocked(toastForeground).mock.calls.filter(([message]) => message === "One: Sign in complete.")
    .length;

it("sets up a provider without a conversation and reports a failed refresh", async () => {
  const state: ProviderSetupState = {
    providers: [
      {
        id: "example",
        name: "Example",
        status: { configured: false },
        methods: [{ type: "api_key", name: "API key" }],
      },
    ],
    flow: null,
  };
  vi.mocked(loadProviderSetup).mockImplementation(async () => structuredClone(state));
  vi.mocked(sendProviderAction).mockImplementation(async (action) => {
    if (action.type === "refresh") return "complete";
    if (action.type === "login")
      state.flow = {
        id: "flow",
        provider: "example",
        operation: "api_key",
        status: "working",
        prompt: { type: "secret", id: "prompt", message: "API key" },
        notices: [],
      };
    if (action.type === "respond")
      state.flow = {
        id: "flow",
        provider: "example",
        operation: "api_key",
        status: "failed",
        message: "Credentials changed, but model refresh failed.",
        notices: [],
      };
  });

  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const button = (text: string) => {
    const result = [...document.querySelectorAll("button")].find(
      (item) => item.textContent === text,
    );
    if (!result) throw new Error(`Missing ${text}`);
    return result;
  };
  try {
    await act(async () => root.render(<ProviderSetupDialog />));
    await act(async () => button("Provider management").click());
    expect(sendProviderAction).toHaveBeenCalledWith({ type: "refresh" });
    await act(async () => button("Refresh providers").click());
    expect(
      vi.mocked(sendProviderAction).mock.calls.filter(([action]) => action.type === "refresh"),
    ).toHaveLength(2);
    await act(async () => button("Add provider").click());
    const select = document.querySelector<HTMLSelectElement>("#provider-selection");
    if (!select) throw new Error("Missing provider selection");
    await act(async () => {
      select.value = "example";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const login = button("Sign in with API key");
    login.focus();
    await act(async () => login.click());
    const input = document.querySelector<HTMLInputElement>("#provider-answer");
    const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
    if (!input || !descriptor?.set) throw new Error("Missing provider prompt");
    await act(async () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
    expect(document.activeElement).toBe(input);
    await act(async () => {
      descriptor.set?.call(input, "fixture-secret");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const continuation = button("Continue");
    continuation.focus();
    await act(async () => continuation.click());
    expect(sendProviderAction).toHaveBeenCalledWith({
      type: "respond",
      id: "flow",
      promptId: "prompt",
      value: "fixture-secret",
    });
    expect(document.body.textContent).toContain("Credentials changed, but model refresh failed.");
    expect(document.body.textContent).not.toContain("fixture-secret");
    expect(document.querySelector('[aria-label="Provider operation"]')?.textContent).toContain(
      "Failed.",
    );
    expect(document.activeElement).toBe(select);
    expect(toastForeground).toHaveBeenCalledTimes(2);
    expect(toastForeground).toHaveBeenLastCalledWith("Example: Sign in failed.", "error");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  }
});

it("offers the provider page and cancels an outstanding account login", async () => {
  const state: ProviderSetupState = {
    providers: [
      {
        id: "example",
        name: "Example",
        status: { configured: false },
        methods: [{ type: "oauth", name: "Account login" }],
      },
    ],
    flow: {
      id: "flow",
      provider: "example",
      operation: "oauth",
      status: "working",
      prompt: { type: "manual_code", id: "code", message: "Paste authorization code" },
      notices: [
        { type: "device_code", verificationUri: "https://example.test/device", userCode: "ABCD" },
      ],
    },
  };
  vi.mocked(loadProviderSetup).mockImplementation(async () => structuredClone(state));
  vi.mocked(sendProviderAction).mockImplementation(async (action) => {
    if (action.type === "cancel" && state.flow) {
      state.flow.status = "canceled";
      delete state.flow.prompt;
      return structuredClone(state.flow);
    }
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const button = (text: string) => {
    const result = [...document.querySelectorAll("button")].find(
      (item) => item.textContent === text,
    );
    if (!result) throw new Error(`Missing ${text}`);
    return result;
  };
  try {
    await act(async () => root.render(<ProviderSetupDialog />));
    await act(async () => button("Provider management").click());
    expect(document.body.textContent).toContain("ABCD");
    expect(document.querySelector<HTMLInputElement>("#provider-answer")?.type).toBe("password");
    await act(async () => button("Open provider page").click());
    expect(openProviderUrl).toHaveBeenCalledWith("https://example.test/device");
    await act(async () => button("Close").click());
    expect(sendProviderAction).toHaveBeenCalledWith({
      type: "cancel",
      id: "flow",
      waitForCompletion: true,
    });
    expect(document.querySelector('[role="dialog"]')).toBeTruthy();
    expect(document.querySelector('[aria-label="Provider operation"]')?.textContent).toContain(
      "Canceled.",
    );
    expect(document.body.textContent).not.toContain("ABCD");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  }
});

it("keeps focus in the operation when a browser callback ends a focused prompt", async () => {
  vi.useFakeTimers();
  const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const state: ProviderSetupState = {
    providers: [],
    flow: {
      id: "flow",
      provider: "example",
      operation: "oauth",
      status: "working",
      prompt: { type: "manual_code", id: "code", message: "Paste authorization code" },
      notices: [],
    },
  };
  vi.mocked(loadProviderSetup).mockImplementation(async () => structuredClone(state));
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<ProviderSetupDialog />));
    const trigger = container.querySelector("button");
    if (!trigger) throw new Error("Missing provider setup");
    await act(async () => trigger.click());
    const input = document.querySelector<HTMLInputElement>("#provider-answer");
    if (!input) throw new Error("Missing authorization prompt");
    input.focus();
    if (!state.flow) throw new Error("Missing provider flow");
    state.flow.status = "complete";
    delete state.flow.prompt;
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(document.activeElement?.id).toBe("provider-selection");
    state.flow.status = "working";
    state.flow.prompt = { type: "manual_code", id: "another", message: "Paste code" };
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    const close = [...document.querySelectorAll("button")].find(
      (item) => item.textContent === "Close",
    );
    if (!close) throw new Error("Missing close action");
    close.focus();
    state.flow.status = "complete";
    delete state.flow.prompt;
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(document.activeElement).toBe(close);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    focused.mockRestore();
    vi.useRealTimers();
    vi.clearAllMocks();
  }
});

it("keeps focus in the operation when its device-code notice disappears", async () => {
  vi.useFakeTimers();
  const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const state: ProviderSetupState = {
    providers: [],
    flow: {
      id: "flow",
      provider: "example",
      operation: "oauth",
      status: "working",
      notices: [
        { type: "device_code", verificationUri: "https://example.test/device", userCode: "ABCD" },
      ],
    },
  };
  vi.mocked(loadProviderSetup).mockImplementation(async () => structuredClone(state));
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<ProviderSetupDialog />));
    const trigger = container.querySelector("button");
    if (!trigger) throw new Error("Missing provider setup");
    await act(async () => trigger.click());
    const copy = [...document.querySelectorAll("button")].find(
      (item) => item.textContent === "Copy device code",
    );
    if (!copy || !state.flow) throw new Error("Missing device code flow");
    copy.focus();
    state.flow.status = "complete";
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(document.activeElement?.id).toBe("provider-selection");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    focused.mockRestore();
    vi.useRealTimers();
    vi.clearAllMocks();
  }
});

it("allows removing an unresolved stored credential", async () => {
  const state: ProviderSetupState = {
    providers: [
      {
        id: "example",
        name: "Example",
        status: { configured: false, source: "stored" },
        methods: [{ type: "api_key", name: "API key" }],
      },
    ],
    flow: null,
  };
  vi.mocked(loadProviderSetup).mockResolvedValue(state);
  vi.mocked(sendProviderAction).mockResolvedValue(undefined);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const button = (text: string) => {
    const result = [...document.querySelectorAll("button")].find(
      (item) => item.textContent === text,
    );
    if (!result) throw new Error(`Missing ${text}`);
    return result;
  };
  try {
    await act(async () => root.render(<ProviderSetupDialog />));
    await act(async () => button("Provider management").click());
    await act(async () => button("Add provider").click());
    const select = document.querySelector<HTMLSelectElement>("#provider-selection");
    if (!select) throw new Error("Missing provider selection");
    await act(async () => {
      select.value = "example";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });

    expect(document.body.textContent).toContain("stored credential status could not be confirmed");
    const remove = button("Remove stored credential");
    remove.focus();
    await act(async () => remove.click());
    expect(sendProviderAction).not.toHaveBeenCalledWith({ type: "logout", provider: "example" });
    await act(async () => button("Keep credential").click());
    expect(document.activeElement).toBe(remove);
    await act(async () => remove.click());
    await act(async () => button("Confirm credential removal").click());
    expect(sendProviderAction).toHaveBeenCalledWith({ type: "logout", provider: "example" });
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  }
});

