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
    expect(toastForeground).toHaveBeenLastCalledWith(
      "Example: Sign in failed. Credentials changed, but model refresh failed.",
      "error",
    );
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

it("presents a closed-dialog outcome once and does not attach it to another provider", async () => {
  const state: ProviderSetupState = {
    providers: [
      { id: "one", name: "One", status: { configured: false }, methods: [] },
      { id: "two", name: "Two", status: { configured: false }, methods: [] },
    ],
    flow: null,
  };
  vi.mocked(loadProviderSetup).mockImplementation(async () => structuredClone(state));
  vi.mocked(sendProviderAction).mockImplementation(async (action) => {
    if (action.type === "acknowledge" && state.flow?.id === action.id) state.flow = null;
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
    await act(async () => button("Close").click());
    state.flow = {
      id: "flow",
      provider: "one",
      operation: "oauth",
      status: "complete",
      notices: [],
    };
    await act(async () => button("Provider management").click());
    expect(document.body.textContent).toContain("One: Sign in — Complete.");
    expect(sendProviderAction).toHaveBeenCalledWith({ type: "acknowledge", id: "flow" });
    const select = document.querySelector<HTMLSelectElement>("#provider-selection");
    if (!select) throw new Error("Missing provider selector");
    await act(async () => {
      select.value = "two";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(document.body.textContent).not.toContain("One: Sign in — Complete.");
    await act(async () => {
      select.value = "one";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(document.body.textContent).not.toContain("One: Sign in — Complete.");
    await act(async () => button("Close").click());
    await act(async () => button("Provider management").click());
    expect(document.body.textContent).not.toContain("One: Sign in — Complete.");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  }
});

it.each(["working", "complete"] as const)(
  "shows a %s flow before the provider requested by Manage",
  async (initialStatus) => {
    const state: ProviderSetupState = {
      providers: [
        { id: "one", name: "One", status: { configured: false }, methods: [] },
        { id: "two", name: "Two", status: { configured: false }, methods: [] },
      ],
      flow: {
        id: "active",
        provider: "one",
        operation: "oauth",
        status: initialStatus,
        notices: [],
      },
    };
    vi.mocked(loadProviderSetup).mockImplementation(async () => structuredClone(state));
    vi.mocked(sendProviderAction).mockImplementation(async (action) => {
      if (action.type === "cancel" && state.flow) state.flow.status = "canceled";
      if (action.type === "acknowledge") state.flow = null;
    });
    const manager = { current: null as { open: (provider?: string) => boolean } | null };
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () => root.render(<ProviderSetupDialog controlRef={manager} />));
      await act(async () => manager.current?.open("two"));
      const select = document.querySelector<HTMLSelectElement>("#provider-selection");
      expect(select?.value).toBe("one");
      if (initialStatus === "working") {
        const cancel = [...document.querySelectorAll("button")].find(
          (item) => item.textContent === "Cancel sign-in",
        );
        if (!cancel) throw new Error("Missing cancel action");
        await act(async () => cancel.click());
      }
      expect(select?.value).toBe("one");
      expect(document.body.textContent).toContain(
        `One: Sign in — ${initialStatus === "working" ? "Canceled" : "Complete"}.`,
      );
      expect(sendProviderAction).toHaveBeenCalledWith({ type: "acknowledge", id: "active" });
    } finally {
      await act(async () => root.unmount());
      container.remove();
      vi.clearAllMocks();
    }
  },
);

it("leaves desktop outcome speech to native feedback while retaining inline status", async () => {
  vi.mocked(hasDesktop).mockReturnValue(true);
  const state: ProviderSetupState = {
    providers: [{ id: "one", name: "One", status: { configured: true }, methods: [] }],
    flow: {
      id: "desktop-outcome",
      provider: "one",
      operation: "oauth",
      status: "complete",
      notices: [],
    },
  };
  vi.mocked(loadProviderSetup).mockImplementation(async () => structuredClone(state));
  vi.mocked(sendProviderAction).mockImplementation(async (action) => {
    if (action.type === "acknowledge") state.flow = null;
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<ProviderSetupDialog />));
    const trigger = container.querySelector("button");
    if (!trigger) throw new Error("Missing provider setup");
    await act(async () => trigger.click());
    expect(document.body.textContent).toContain("One: Sign in — Complete.");
    expect(sendProviderAction).toHaveBeenCalledWith({ type: "acknowledge", id: "desktop-outcome" });
    await act(async () => window.dispatchEvent(new Event("focus")));
    const close = [...document.querySelectorAll("button")].find(
      (item) => item.textContent === "Close",
    );
    if (!close) throw new Error("Missing close action");
    await act(async () => close.click());
    await act(async () => trigger.click());
    expect(document.body.textContent).not.toContain("One: Sign in — Complete.");
    expect(
      vi.mocked(sendProviderAction).mock.calls.filter(([action]) => action.type === "acknowledge"),
    ).toHaveLength(1);
    expect(toastForeground).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.mocked(hasDesktop).mockReturnValue(false);
    vi.clearAllMocks();
  }
});

it("keeps a browser outcome readable without announcing when speech is disabled", async () => {
  vi.mocked(loadProviderSetup).mockResolvedValue({
    providers: [{ id: "one", name: "One", status: { configured: false }, methods: [] }],
    flow: {
      id: "silent-outcome",
      provider: "one",
      operation: "oauth",
      status: "failed",
      notices: [],
    },
  });
  vi.mocked(sendProviderAction).mockResolvedValue(undefined);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(<ProviderSetupDialog feedback={{ events: { error: { speech: false } } }} />),
    );
    const trigger = container.querySelector("button");
    if (!trigger) throw new Error("Missing provider setup");
    await act(async () => trigger.click());
    expect(document.body.textContent).toContain("One: Sign in — Failed.");
    expect(sendProviderAction).toHaveBeenCalledWith({ type: "acknowledge", id: "silent-outcome" });
    expect(toastForeground).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  }
});

it("explains a rejected action without showing arbitrary server details", async () => {
  vi.mocked(loadProviderSetup).mockResolvedValue({
    providers: [
      {
        id: "one",
        name: "One",
        status: { configured: false },
        methods: [{ type: "api_key", name: "Use API key" }],
      },
    ],
    flow: null,
  });
  vi.mocked(sendProviderAction).mockImplementation(async (action) => {
    if (action.type === "login")
      throw new HttpError("secret details", 409, "provider-action-rejected");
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
    await act(async () => button("Add provider").click());
    const select = document.querySelector<HTMLSelectElement>("#provider-selection");
    if (!select) throw new Error("Missing provider selector");
    await act(async () => {
      select.value = "one";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => button("Sign in with API key").click());
    expect(document.body.textContent).toContain(
      "The provider action is unavailable, expired, or another operation is active.",
    );
    expect(document.body.textContent).not.toContain("secret details");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  }
});

it("retries a failed outcome acknowledgement without presenting the outcome twice", async () => {
  const state: ProviderSetupState = {
    providers: [{ id: "one", name: "One", status: { configured: true }, methods: [] }],
    flow: { id: "ack-retry", provider: "one", operation: "oauth", status: "complete", notices: [] },
  };
  let attempts = 0;
  vi.mocked(loadProviderSetup).mockImplementation(async () => structuredClone(state));
  vi.mocked(sendProviderAction).mockImplementation(async (action) => {
    if (action.type === "acknowledge") {
      if (++attempts <= 2) throw new Error("offline");
      state.flow = null;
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
    expect(document.body.textContent).toContain("Cannot acknowledge the provider outcome.");
    expect(outcomeCount()).toBe(1);
    expect(toastForeground).toHaveBeenCalledWith(
      "Cannot acknowledge the provider outcome.",
      "error",
    );
    await act(async () => button("Close").click());
    await act(async () => button("Provider management").click());
    expect(attempts).toBe(2);
    expect(outcomeCount()).toBe(1);
    expect(document.body.textContent).not.toContain("One: Sign in — Complete.");
    expect(document.body.textContent).toContain("Reopen setup to retry.");
    await act(async () => button("Close").click());
    await act(async () => button("Provider management").click());
    expect(attempts).toBe(3);
    expect(outcomeCount()).toBe(1);
    expect(document.body.textContent).not.toContain("One: Sign in — Complete.");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  }
});
