// @vitest-environment happy-dom
import { act, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import type { ProviderSetupState } from "contracts";
import { expect, it, vi } from "vite-plus/test";
import { loadProviderSetup, sendProviderAction } from "./provider-api";
import { ProviderSetupDialog } from "./provider-setup-dialog";

vi.mock("./provider-api", () => ({ loadProviderSetup: vi.fn(), sendProviderAction: vi.fn() }));
vi.mock("../../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
vi.mock("../../platform/platform", () => ({
  hasDesktop: () => false,
  openProviderUrl: vi.fn(),
  providerFeedbackPresented: vi.fn(),
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("focuses an existing device code when the dialog opens in StrictMode", async () => {
  vi.useFakeTimers();
  const state: ProviderSetupState = {
    providers: [],
    flow: {
      id: "flow",
      provider: "github-copilot",
      operation: "oauth",
      status: "working",
      notices: [
        { type: "device_code", verificationUri: "https://example.test/device", userCode: "ABCD" },
      ],
    },
  };
  vi.mocked(loadProviderSetup).mockImplementation(async () => structuredClone(state));
  vi.mocked(sendProviderAction).mockResolvedValue("complete");
  const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <StrictMode>
          <ProviderSetupDialog />
        </StrictMode>,
      ),
    );
    const opener = container.querySelector("button");
    if (!opener) throw new Error("Missing provider manager");
    await act(async () => opener.click());
    await act(async () => vi.advanceTimersByTimeAsync(50));
    expect(document.activeElement?.textContent).toBe("Enter this code on the provider page: ABCD");
    if (!state.flow) throw new Error("Missing provider flow");
    state.flow.status = "complete";
    await act(async () => vi.advanceTimersByTimeAsync(1100));
    expect(document.activeElement?.id).toBe("provider-selection");
  } finally {
    await act(async () => root.unmount());
    focused.mockRestore();
    vi.useRealTimers();
    container.remove();
    vi.clearAllMocks();
  }
});

it("continues GitHub sign-in with the default domain and focuses the resulting code", async () => {
  const state: ProviderSetupState = {
    providers: [],
    flow: {
      id: "flow",
      provider: "github-copilot",
      operation: "oauth",
      status: "working",
      prompt: {
        type: "text",
        id: "enterprise",
        message: "GitHub Enterprise URL/domain (blank for github.com)",
        placeholder: "company.ghe.com",
      },
      notices: [],
    },
  };
  vi.mocked(loadProviderSetup).mockImplementation(async () => structuredClone(state));
  vi.mocked(sendProviderAction).mockImplementation(async (action) => {
    if (action.type === "respond" && state.flow) {
      delete state.flow.prompt;
      state.flow.notices.push({
        type: "device_code",
        verificationUri: "https://example.test/device",
        userCode: "ABCD-1234",
      });
    }
    return "complete";
  });
  const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <StrictMode>
          <ProviderSetupDialog />
        </StrictMode>,
      ),
    );
    const opener = container.querySelector("button");
    if (!opener) throw new Error("Missing provider manager");
    await act(async () => opener.click());
    const standard = [...document.querySelectorAll("button")].find(
      (button) => button.textContent === "Continue with github.com",
    );
    if (!standard) throw new Error("Missing standard GitHub sign-in");
    expect(document.querySelector("#provider-answer")).toBeNull();
    expect(document.body.textContent).toContain("Choose how to sign in.");
    await act(async () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
    expect(document.activeElement).toBe(standard);
    await act(async () => standard.click());
    expect(sendProviderAction).toHaveBeenCalledWith({
      type: "respond",
      id: "flow",
      promptId: "enterprise",
      value: "",
    });
    await act(async () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
    expect(document.activeElement?.textContent).toBe(
      "Enter this code on the provider page: ABCD-1234",
    );
  } finally {
    await act(async () => root.unmount());
    focused.mockRestore();
    container.remove();
    vi.clearAllMocks();
  }
});

it("submits a custom GitHub Enterprise URL through the active provider prompt", async () => {
  const state: ProviderSetupState = {
    providers: [],
    flow: {
      id: "flow",
      provider: "github-copilot",
      operation: "oauth",
      status: "working",
      prompt: {
        type: "text",
        id: "enterprise",
        message: "GitHub Enterprise URL/domain (blank for github.com)",
        placeholder: "company.ghe.com",
      },
      notices: [],
    },
  };
  vi.mocked(loadProviderSetup).mockImplementation(async () => structuredClone(state));
  vi.mocked(sendProviderAction).mockResolvedValue("complete");
  const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<ProviderSetupDialog />));
    const opener = container.querySelector("button");
    if (!opener) throw new Error("Missing provider manager");
    await act(async () => opener.click());
    const custom = [...document.querySelectorAll("button")].find(
      (button) => button.textContent === "Enter a custom GitHub Enterprise URL",
    );
    if (!custom) throw new Error("Missing custom GitHub sign-in");
    custom.focus();
    await act(async () => custom.click());
    const input = document.querySelector<HTMLInputElement>("#provider-answer");
    if (!input) throw new Error("Missing GitHub Enterprise URL input");
    expect(custom.getAttribute("aria-expanded")).toBe("true");
    expect(custom.getAttribute("aria-controls")).toBe(input.closest("form")?.id);
    await act(async () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
    expect(document.activeElement).toBe(input);
    const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
    if (!descriptor?.set) throw new Error("Missing URL input setter");
    await act(async () => {
      descriptor.set?.call(input, "https://company.ghe.com");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () =>
      input
        .closest("form")
        ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    expect(sendProviderAction).toHaveBeenCalledWith({
      type: "respond",
      id: "flow",
      promptId: "enterprise",
      value: "https://company.ghe.com",
    });
  } finally {
    await act(async () => root.unmount());
    focused.mockRestore();
    container.remove();
    vi.clearAllMocks();
  }
});

it("keeps a simultaneous manual-code prompt focused until it is removed", async () => {
  vi.useFakeTimers();
  const state: ProviderSetupState = {
    providers: [],
    flow: {
      id: "flow",
      provider: "example",
      operation: "oauth",
      status: "working",
      prompt: { type: "manual_code", id: "manual", message: "Paste authorization code" },
      notices: [
        {
          type: "auth_url",
          url: "https://example.test/sign-in",
          instructions: "Open the sign-in page and paste the resulting code.",
        },
        { type: "device_code", verificationUri: "https://example.test/device", userCode: "ABCD" },
      ],
    },
  };
  vi.mocked(loadProviderSetup).mockImplementation(async () => structuredClone(state));
  vi.mocked(sendProviderAction).mockResolvedValue("complete");
  const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<ProviderSetupDialog />));
    const opener = container.querySelector("button");
    if (!opener) throw new Error("Missing provider manager");
    await act(async () => opener.click());
    await act(async () => vi.advanceTimersByTimeAsync(50));
    const input = document.querySelector<HTMLInputElement>("#provider-answer");
    if (!input || !state.flow) throw new Error("Missing manual-code prompt");
    const descriptions = (input.getAttribute("aria-describedby") ?? "")
      .split(" ")
      .map((id) => document.getElementById(id)?.textContent);
    expect(descriptions).toContain("Open the sign-in page and paste the resulting code.");
    expect(descriptions).toContain("Enter this code on the provider page: ABCD");
    expect(document.body.textContent).toContain("Open sign-in page");
    input.focus();
    state.flow.notices.push({
      type: "device_code",
      verificationUri: "https://example.test/device",
      userCode: "EFGH",
    });
    await act(async () => vi.advanceTimersByTimeAsync(1100));
    expect(document.activeElement).toBe(input);
    const updatedDescriptions = (input.getAttribute("aria-describedby") ?? "")
      .split(" ")
      .map((id) => document.getElementById(id)?.textContent);
    expect(updatedDescriptions).toContain("Enter this code on the provider page: EFGH");
    expect(updatedDescriptions).not.toContain("Enter this code on the provider page: ABCD");
    delete state.flow.prompt;
    await act(async () => vi.advanceTimersByTimeAsync(1100));
    await act(async () => vi.advanceTimersByTimeAsync(50));
    expect(document.activeElement?.textContent).toBe("Enter this code on the provider page: EFGH");
  } finally {
    await act(async () => root.unmount());
    focused.mockRestore();
    vi.useRealTimers();
    container.remove();
    vi.clearAllMocks();
  }
});

it.each(["github-copilot", "radius"])(
  "focuses a new %s device code without refocusing on polling or stealing outside focus",
  async (provider) => {
    vi.useFakeTimers();
    const state: ProviderSetupState = {
      providers: [],
      flow: { id: "flow", provider, operation: "oauth", status: "working", notices: [] },
    };
    vi.mocked(loadProviderSetup).mockImplementation(async () => structuredClone(state));
    vi.mocked(sendProviderAction).mockResolvedValue("complete");
    const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () => root.render(<ProviderSetupDialog />));
      const opener = container.querySelector("button");
      if (!opener) throw new Error("Missing provider manager");
      await act(async () => opener.click());
      const cancel = [...document.querySelectorAll("button")].find(
        (button) => button.textContent === "Cancel sign-in",
      );
      if (!cancel || !state.flow) throw new Error("Missing active sign-in");
      cancel.focus();
      state.flow.notices.push({
        type: "device_code",
        verificationUri: "https://example.test/device",
        userCode: "ABCD-1234",
      });
      await act(async () => vi.advanceTimersByTimeAsync(1100));
      await act(async () => vi.advanceTimersByTimeAsync(50));
      expect(document.activeElement?.textContent).toBe(
        "Enter this code on the provider page: ABCD-1234",
      );
      expect(document.activeElement?.getAttribute("tabindex")).toBe("-1");
      const open = [...document.querySelectorAll("button")].find(
        (button) => button.textContent === "Open provider page",
      );
      if (!open) throw new Error("Missing provider page button");
      open.focus();
      const beforePoll = vi.mocked(loadProviderSetup).mock.calls.length;
      await act(async () => vi.advanceTimersByTimeAsync(1100));
      expect(vi.mocked(loadProviderSetup).mock.calls.length).toBeGreaterThan(beforePoll);
      expect(document.activeElement).toBe(open);
      const close = [...document.querySelectorAll("button")].find(
        (button) => button.textContent === "Close",
      );
      if (!close) throw new Error("Missing close button");
      close.focus();
      state.flow.notices.push({
        type: "device_code",
        verificationUri: "https://example.test/device",
        userCode: "EFGH-5678",
      });
      await act(async () => vi.advanceTimersByTimeAsync(1100));
      await act(async () => vi.advanceTimersByTimeAsync(50));
      expect(document.body.textContent).toContain("EFGH-5678");
      expect(document.activeElement).toBe(close);
      focused.mockReturnValue(false);
      cancel.focus();
      state.flow.notices.push({
        type: "device_code",
        verificationUri: "https://example.test/device",
        userCode: "IJKL-9012",
      });
      await act(async () => vi.advanceTimersByTimeAsync(1100));
      await act(async () => vi.advanceTimersByTimeAsync(50));
      expect(document.body.textContent).toContain("IJKL-9012");
      expect(document.activeElement).toBe(cancel);
    } finally {
      await act(async () => root.unmount());
      focused.mockRestore();
      vi.useRealTimers();
      container.remove();
      vi.clearAllMocks();
    }
  },
  10_000,
);
