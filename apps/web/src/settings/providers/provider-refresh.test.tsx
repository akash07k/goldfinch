// @vitest-environment happy-dom
import { act, createRef } from "react";
import { createRoot } from "react-dom/client";
import type { ProviderSetupState } from "contracts";
import { expect, it, vi } from "vite-plus/test";
import { unavailable } from "../../test-support/unavailable";
import { toastForeground } from "../../feedback/foreground-toast";
import { loadProviderSetup, sendProviderAction } from "./provider-api";
import { ProviderRefreshButton } from "./provider-refresh-button";
import { ProviderSetupDialog } from "./provider-setup-dialog";

vi.mock("./provider-api", () => ({ loadProviderSetup: vi.fn(), sendProviderAction: vi.fn() }));
vi.mock("../../platform/platform", () => ({
  hasDesktop: () => false,
  openProviderUrl: vi.fn(),
  providerFeedbackPresented: vi.fn(),
}));
vi.mock("../../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
vi.mock("../../feedback/foreground-announcement", () => ({
  announceForeground: vi.fn(),
  isForeground: () => true,
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it.each([
  ["EXAMPLE", "example"],
  ["Example Service", "example"],
])("selects provider %s without starting sign-in", async (requested, expected) => {
  const state: ProviderSetupState = {
    providers: [
      {
        id: "example",
        name: "Example Service",
        status: { configured: false },
        methods: [{ type: "api_key", name: "API key" }],
      },
    ],
    flow: null,
  };
  vi.mocked(loadProviderSetup).mockResolvedValue(state);
  vi.mocked(sendProviderAction).mockResolvedValue("complete");
  const manager = createRef<{ open: (provider?: string) => boolean }>();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<ProviderSetupDialog controlRef={manager} />));
    await act(async () => manager.current?.open(requested));
    const select = document.querySelector<HTMLSelectElement>("#provider-selection");
    expect(select?.value).toBe(expected);
    expect(document.body.textContent).toContain("API key");
    expect(
      vi.mocked(sendProviderAction).mock.calls.some(([action]) => action.type === "login"),
    ).toBe(false);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  }
});

it.each([
  ["missing", "No provider matches"],
  ["shared", "More than one provider matches"],
])(
  "explains an unavailable or ambiguous provider %s and allows selection",
  async (requested, text) => {
    const state: ProviderSetupState = {
      providers: [
        { id: "shared", name: "First", status: { configured: false }, methods: [] },
        { id: "second", name: "Shared", status: { configured: false }, methods: [] },
      ],
      flow: null,
    };
    vi.mocked(loadProviderSetup).mockResolvedValue(state);
    vi.mocked(sendProviderAction).mockResolvedValue("complete");
    const manager = createRef<{ open: (provider?: string) => boolean }>();
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () => root.render(<ProviderSetupDialog controlRef={manager} />));
      await act(async () => manager.current?.open(requested));
      expect(document.body.textContent).toContain(text);
      const select = document.querySelector<HTMLSelectElement>("#provider-selection");
      if (!select) throw new Error("Missing provider selection");
      expect(select.value).toBe("");
      await act(async () => {
        select.value = "second";
        select.dispatchEvent(new Event("change", { bubbles: true }));
      });
      expect(select.value).toBe("second");
      expect(document.body.textContent).not.toContain(text);
    } finally {
      await act(async () => root.unmount());
      container.remove();
      vi.clearAllMocks();
    }
  },
);

it("resolves the requested provider after loading and preserves an existing login flow", async () => {
  let finishLoad!: (state: ProviderSetupState) => void;
  vi.mocked(loadProviderSetup).mockImplementation(
    () => new Promise((resolve) => (finishLoad = resolve)),
  );
  vi.mocked(sendProviderAction).mockResolvedValue("complete");
  const manager = createRef<{ open: (provider?: string) => boolean }>();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<ProviderSetupDialog controlRef={manager} />));
    await act(async () => manager.current?.open("Other"));
    expect(document.body.textContent).toContain("Loading providers");
    await act(async () =>
      finishLoad({
        providers: [
          { id: "example", name: "Example", status: { configured: false }, methods: [] },
          { id: "other", name: "Other", status: { configured: false }, methods: [] },
        ],
        flow: {
          id: "flow",
          provider: "example",
          operation: "oauth",
          status: "working",
          prompt: { type: "manual_code", id: "code", message: "Paste authorization code" },
          notices: [],
        },
      }),
    );
    expect(document.querySelector<HTMLSelectElement>("#provider-selection")?.value).toBe("example");
    expect(document.body.textContent).toContain("Paste authorization code");
    expect(
      vi.mocked(sendProviderAction).mock.calls.some(([action]) => action.type === "login"),
    ).toBe(false);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  }
});

it("offers an explicit llama.cpp refresh without loading a model", async () => {
  const state: ProviderSetupState = {
    providers: [{ id: "llama.cpp", name: "llama.cpp", status: { configured: true }, methods: [] }],
    flow: null,
  };
  let finish!: () => void;
  const pending = new Promise<undefined>((resolve) => (finish = () => resolve(undefined)));
  vi.mocked(loadProviderSetup).mockResolvedValue(state);
  vi.mocked(sendProviderAction).mockImplementation(async (action) =>
    action.type === "refresh-llama" ? pending : action.type === "refresh" ? "complete" : undefined,
  );
  const manager = createRef<{ open: (provider?: string) => boolean }>();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<ProviderSetupDialog controlRef={manager} />));
    await act(async () => manager.current?.open("llama.cpp"));
    const refresh = [...document.querySelectorAll("button")].find(
      (item) => item.textContent === "Refresh llama.cpp models",
    );
    if (!refresh) throw new Error("Missing llama.cpp refresh button");
    expect(document.body.textContent).toContain("does not load a model");
    refresh.focus();
    await act(async () => refresh.click());
    expect(sendProviderAction).toHaveBeenCalledWith({ type: "refresh-llama" });
    expect(document.activeElement).toBe(refresh);
    expect(refresh.getAttribute("aria-disabled")).toBe("true");
    await act(async () => finish());
    expect(toastForeground).toHaveBeenCalledWith("llama.cpp models refreshed.", "success");
    vi.mocked(sendProviderAction).mockRejectedValueOnce(new Error("server unavailable"));
    await act(async () => refresh.click());
    const failure =
      "Cannot refresh llama.cpp models. Check its setup, server, and Pi offline settings.";
    expect(toastForeground).toHaveBeenCalledWith(failure, "error");
    expect(document.body.textContent).toContain(failure);
  } finally {
    finish();
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  }
});

it.each(["success", "failure"])(
  "keeps sign-in cancellation available while a queued refresh awaits %s",
  async (outcome) => {
    const state: ProviderSetupState = {
      providers: [{ id: "one", name: "One", status: { configured: false }, methods: [] }],
      flow: {
        id: "flow",
        provider: "one",
        operation: "oauth",
        status: "working",
        prompt: { id: "prompt", type: "text", message: "Authorization code" },
        notices: [],
      },
    };
    let finish!: (value: "complete") => void;
    let fail!: (error: Error) => void;
    const pending = new Promise<"complete">((resolve, reject) => {
      finish = resolve;
      fail = reject;
    });
    vi.mocked(loadProviderSetup).mockImplementation(async () => structuredClone(state));
    vi.mocked(sendProviderAction).mockImplementation(async (action) => {
      if (action.type === "refresh") return action.waitForCompletion ? pending : "queued";
      if (action.type === "cancel" && state.flow) {
        state.flow.status = "canceled";
        delete state.flow.prompt;
        if (outcome === "success") finish("complete");
        else fail(new Error("refresh failed"));
      }
      if (action.type === "acknowledge") state.flow = null;
    });
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    function button(label: string) {
      const result = [...document.querySelectorAll("button")].find(
        (item) => item.textContent === label,
      );

      if (!result) throw new Error(`Missing ${label}`);
      return result;
    }
    try {
      await act(async () => root.render(<ProviderSetupDialog />));
      await act(async () => button("Provider management").click());
      const refresh = button("Refresh providers");
      refresh.focus();
      await act(async () => refresh.click());
      expect(document.activeElement).toBe(refresh);
      expect(refresh.getAttribute("aria-disabled")).toBe("true");
      expect(toastForeground).toHaveBeenCalledWith(
        "Provider refresh queued until the current operation finishes.",
        "info",
      );
      expect(toastForeground).not.toHaveBeenCalledWith("Providers refreshed.", "success");
      const cancel = button("Cancel sign-in");
      expect(unavailable(cancel)).toBe(false);
      expect(cancel.getAttribute("aria-disabled")).not.toBe("true");
      await act(async () => cancel.click());
      expect(sendProviderAction).toHaveBeenCalledWith({ type: "cancel", id: "flow" });
      if (outcome === "success") {
        expect(toastForeground).toHaveBeenCalledWith("Providers refreshed.", "success");
      } else {
        expect(toastForeground).toHaveBeenCalledWith(
          "Cannot refresh Pi provider configuration. Try again.",
          "error",
        );
        expect(document.body.textContent).toContain(
          "Cannot refresh Pi provider configuration. Try again.",
        );
      }
    } finally {
      await act(async () => root.unmount());
      container.remove();
      vi.clearAllMocks();
    }
  },
);

it("reports a requested refresh after its view closes", async () => {
  let finish!: (value: "complete") => void;
  const pending = new Promise<"complete">((resolve) => (finish = resolve));
  vi.mocked(sendProviderAction).mockReturnValue(pending);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  let mounted = true;
  const onPendingChange = vi.fn();
  try {
    await act(async () => root.render(<ProviderRefreshButton onPendingChange={onPendingChange} />));
    const refresh = container.querySelector("button");
    if (!refresh) throw new Error("Missing refresh button");
    await act(async () => refresh.click());
    await act(async () => root.unmount());
    mounted = false;
    await act(async () => finish("complete"));
    expect(onPendingChange.mock.calls).toEqual([[true], [false]]);
    expect(toastForeground).toHaveBeenCalledWith("Providers refreshed.", "success");
  } finally {
    if (mounted) await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  }
});
