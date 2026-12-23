// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { ProviderEditorState, ProviderSetupState } from "contracts";
import { expect, it, vi } from "vite-plus/test";
import { unavailable } from "../../../test-support/unavailable";
import {
  loadProviderEditor,
  loadProviderSetup,
  sendProviderAction,
  sendProviderEdit,
} from "../provider-api";
import { ProviderSetupDialog } from "../provider-setup-dialog";

vi.mock("../../../feedback/foreground-announcement", () => ({
  announceForeground: vi.fn(),
  isForeground: () => true,
}));
vi.mock("../../../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
vi.mock("../../../platform/platform", () => ({
  hasDesktop: () => false,
  openProviderUrl: vi.fn(),
  providerFeedbackPresented: vi.fn(),
}));
vi.mock("../provider-api", () => ({
  loadProviderSetup: vi.fn(),
  sendProviderAction: vi.fn().mockResolvedValue(undefined),
  loadProviderEditor: vi.fn(),
  sendProviderEdit: vi.fn(),
  discoverProviderModels: vi.fn(),
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function button(text: string) {
  const found = [...document.querySelectorAll("button")].find((item) => item.textContent === text);
  if (!found) throw new Error(`Missing ${text}`);
  return found;
}

it("offers an independent provider without selecting a catalog provider", async () => {
  vi.mocked(loadProviderSetup).mockResolvedValue({ providers: [], flow: null });
  vi.mocked(loadProviderEditor).mockResolvedValue({
    revision: "rev",
    config: { providers: {} },
    models: [],
    registeredProviders: [],
  });
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  try {
    await act(async () => root.render(<ProviderSetupDialog />));
    await act(async () => button("Provider management").click());
    await act(async () => button("Add provider").click());
    await act(async () => button("Add independent provider").click());
    expect(document.querySelector<HTMLInputElement>("#provider-editor-id")?.readOnly).toBe(false);
    await act(async () => button("Cancel").click());
    await act(async () => button("Back to provider setup").click());
    expect(document.activeElement).toBe(button("Add independent provider"));
  } finally {
    await act(async () => root.unmount());
    element.remove();
    vi.clearAllMocks();
  }
});

it.each([true, false])(
  "opens selected-provider removal and guards a stale definition (exists: %s)",
  async (exists) => {
    const setup: ProviderSetupState = {
      providers: [
        {
          id: "local",
          name: "Local",
          hasDefinition: true,
          status: { configured: true, source: "stored" },
          methods: [],
        },
      ],
      flow: null,
    };
    vi.mocked(loadProviderSetup).mockImplementation(async () => structuredClone(setup));
    vi.mocked(loadProviderEditor).mockResolvedValue({
      revision: "rev",
      config: { providers: exists ? { local: { name: "Local" } } : {} },
      models: [],
      registeredProviders: ["local"],
    });
    vi.mocked(sendProviderEdit).mockImplementation(async () => {
      setup.providers = [];
    });
    const element = document.createElement("div");
    document.body.append(element);
    const root = createRoot(element);
    try {
      await act(async () => root.render(<ProviderSetupDialog />));
      await act(async () => button("Provider management").click());
      const manage = document.querySelector<HTMLButtonElement>(
        '[aria-label="Manage Local (local)"]',
      );
      if (!manage) throw new Error("Missing provider management action");
      await act(async () => manage.click());
      expect(document.body.textContent).toContain("Authentication");
      expect(document.body.textContent).toContain("Models and configuration");
      await act(async () => button("Remove provider definition").click());
      if (exists) {
        expect(document.body.textContent).toContain("including its inline API key");
        const credential = document.querySelector<HTMLInputElement>("#remove-provider-credential");
        if (!credential) throw new Error("Missing credential option");
        await act(async () => credential.click());
        await act(async () => button("Confirm removal").click());
        expect(sendProviderEdit).toHaveBeenCalledWith({
          type: "remove-provider",
          revision: "rev",
          provider: "local",
          removeCredential: true,
        });
      } else {
        expect(document.body.textContent).toContain("definition no longer exists");
        expect(unavailable(button("Confirm removal"))).toBe(true);
        expect(sendProviderEdit).not.toHaveBeenCalled();
        await act(async () => button("Cancel").click());
      }
      await act(async () => button("Back to provider setup").click());
      expect(document.activeElement).toBe(
        exists
          ? document.querySelector("#provider-selection")
          : button("Remove provider definition"),
      );
    } finally {
      await act(async () => root.unmount());
      element.remove();
      vi.clearAllMocks();
    }
  },
);

it("opens the shared editor from provider setup and saves the selected provider", async () => {
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  vi.mocked(loadProviderSetup).mockResolvedValue({
    providers: [
      { id: "local", name: "Local", status: { configured: true, source: "stored" }, methods: [] },
    ],
    flow: null,
  });
  vi.mocked(loadProviderEditor).mockResolvedValue({
    revision: "rev",
    config: {
      providers: {
        local: { name: "Local", baseUrl: "http://localhost:1234/v1", api: "openai-completions" },
      },
    },
    models: [],
    registeredProviders: ["local"],
  });
  vi.mocked(sendProviderEdit).mockResolvedValue(undefined);
  try {
    await act(async () => root.render(<ProviderSetupDialog />));
    await act(async () => button("Provider management").click());
    await act(async () => button("Add provider").click());
    const select = document.querySelector<HTMLSelectElement>("#provider-selection");
    if (!select) throw new Error("Missing provider selector");
    await act(async () => {
      select.value = "local";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => button("Edit providers and models").click());
    expect(document.body.textContent).toContain("Selected provider: local");
    expect(document.querySelector("#provider-selection")).toBeNull();
    await act(async () => button("Edit provider definition").click());
    const input = document.querySelector<HTMLInputElement>("#provider-editor-name");
    const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
    if (!input || !descriptor?.set) throw new Error("Missing provider name");
    await act(async () => {
      descriptor.set!.call(input, "Updated");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () =>
      document
        .querySelector("form")
        ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    expect(sendProviderEdit).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "save-provider",
        provider: "local",
        fields: { name: "Updated" },
      }),
    );
    await act(async () => button("Back to provider setup").click());
    expect(document.querySelector<HTMLSelectElement>("#provider-selection")?.value).toBe("local");
    expect(document.activeElement).toBe(button("Edit providers and models"));
  } finally {
    await act(async () => root.unmount());
    element.remove();
    vi.clearAllMocks();
  }
});

it.each(["stays", "moves"])(
  "keeps appropriate focus after a new provider save (%s)",
  async (focus) => {
    let finishSave!: () => void;
    vi.mocked(sendProviderEdit).mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finishSave = resolve;
      }),
    );
    vi.mocked(loadProviderSetup).mockResolvedValue({ providers: [], flow: null });
    const editorState = {
      revision: "rev",
      config: { providers: {} },
      models: [],
      registeredProviders: [],
    };
    vi.mocked(loadProviderEditor)
      .mockResolvedValueOnce(editorState)
      .mockResolvedValueOnce(editorState)
      .mockReturnValueOnce(new Promise(() => {}));
    const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const element = document.createElement("div");
    document.body.append(element);
    const root = createRoot(element);
    try {
      await act(async () => root.render(<ProviderSetupDialog />));
      await act(async () => button("Provider management").click());
      await act(async () => button("Add provider").click());
      await act(async () => button("Add independent provider").click());
      const id = document.querySelector<HTMLInputElement>("#provider-editor-id");
      const form = document.querySelector("form");
      const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
      if (!id || !form || !descriptor?.set) throw new Error("Missing provider form");
      await act(async () => {
        descriptor.set?.call(id, "new-provider");
        id.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(async () =>
        form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
      );
      if (focus === "moves") button("Close").focus();
      await act(async () => finishSave());
      expect(document.body.textContent).toContain("Selected provider: new-provider");
      expect(loadProviderEditor).toHaveBeenCalledTimes(2);
      expect(document.activeElement).toBe(
        focus === "moves"
          ? button("Close")
          : document.querySelector('[aria-label="Provider configuration editor"] h3'),
      );
      await act(async () => button("Close").click());
      expect(document.body.textContent).not.toContain("Discard the unsaved draft?");
      expect(document.querySelector('[role="dialog"]')).toBeNull();
    } finally {
      await act(async () => root.unmount());
      focused.mockRestore();
      element.remove();
      vi.mocked(loadProviderEditor).mockReset();
      vi.clearAllMocks();
    }
  },
);

it.each(["stays", "moves"])("respects focus during a delayed editor retry (%s)", async (focus) => {
  let finishLoad!: (value: ProviderEditorState) => void;
  const pending = new Promise<ProviderEditorState>((resolve) => {
    finishLoad = resolve;
  });
  vi.mocked(loadProviderSetup).mockResolvedValue({ providers: [], flow: null });
  vi.mocked(loadProviderEditor)
    .mockRejectedValueOnce(new Error("offline"))
    .mockReturnValueOnce(pending);
  const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  try {
    await act(async () => root.render(<ProviderSetupDialog />));
    await act(async () => button("Provider management").click());
    await act(async () => button("Add provider").click());
    await act(async () => button("Add independent provider").click());
    button("Retry").focus();
    await act(async () => button("Retry").click());
    if (focus === "moves") button("Close").focus();
    await act(async () =>
      finishLoad({
        revision: "rev",
        config: { providers: {} },
        models: [],
        registeredProviders: [],
      }),
    );
    expect(document.activeElement).toBe(
      focus === "moves" ? button("Close") : document.querySelector("#provider-editor-id"),
    );
  } finally {
    await act(async () => root.unmount());
    focused.mockRestore();
    element.remove();
    vi.mocked(loadProviderEditor).mockReset();
    vi.clearAllMocks();
  }
});

it("retains an editor draft while another provider authentication is active", async () => {
  vi.useFakeTimers();
  const setup: ProviderSetupState = {
    providers: [
      { id: "local", name: "Local", status: { configured: true }, methods: [] },
      { id: "other", name: "Other", status: { configured: false }, methods: [] },
    ],
    flow: null,
  };
  vi.mocked(loadProviderSetup).mockImplementation(async () => structuredClone(setup));
  vi.mocked(loadProviderEditor).mockResolvedValue({
    revision: "rev",
    config: {
      providers: {
        local: { name: "Local", baseUrl: "http://localhost:1234", api: "openai-completions" },
      },
    },
    models: [],
    registeredProviders: ["local", "other"],
  });

  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  try {
    await act(async () => root.render(<ProviderSetupDialog />));
    await act(async () => button("Provider management").click());
    await act(async () => button("Add provider").click());
    const select = document.querySelector<HTMLSelectElement>("#provider-selection");
    if (!select) throw new Error("Missing provider selector");
    await act(async () => {
      select.value = "local";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => button("Edit providers and models").click());
    await act(async () => button("Edit provider definition").click());
    const input = document.querySelector<HTMLInputElement>("#provider-editor-name");
    const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
    if (!input || !descriptor?.set) throw new Error("Missing provider name");
    await act(async () => {
      descriptor.set!.call(input, "Draft");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    setup.flow = {
      id: "flow",
      provider: "other",
      operation: "oauth",
      status: "working",
      notices: [],
    };
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(document.querySelector<HTMLInputElement>("#provider-editor-name")?.value).toBe("Draft");
    expect(unavailable(button("Save provider"))).toBe(true);
    expect(document.body.textContent).toContain("authentication operation is active");
    expect(button("Cancel sign-in")).toBeTruthy();
    setup.flow.status = "canceled";
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(document.querySelector<HTMLInputElement>("#provider-editor-name")?.value).toBe("Draft");
    expect(unavailable(button("Save provider"))).toBe(false);
    await act(async () => button("Cancel").click());
    await act(async () => button("Discard draft").click());
    setup.flow.status = "working";
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    await act(async () => button("Back to provider setup").click());
    expect(document.activeElement).toBe(button("Cancel sign-in"));
  } finally {
    await act(async () => root.unmount());
    element.remove();
    vi.useRealTimers();
    vi.clearAllMocks();
  }
});

it("uses Escape to return one editor view and Close to guard an edited draft", async () => {
  vi.mocked(loadProviderSetup).mockResolvedValue({
    providers: [{ id: "local", name: "Local", status: { configured: true }, methods: [] }],
    flow: null,
  });
  vi.mocked(loadProviderEditor).mockResolvedValue({
    revision: "rev",
    config: { providers: { local: { name: "Local" } } },
    models: [],
    registeredProviders: ["local"],
  });
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  try {
    await act(async () => root.render(<ProviderSetupDialog />));
    await act(async () => button("Provider management").click());
    await act(async () => button("Add provider").click());
    const select = document.querySelector<HTMLSelectElement>("#provider-selection");
    if (!select) throw new Error("Missing provider selector");
    await act(async () => {
      select.value = "local";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => button("Edit providers and models").click());
    await act(async () => button("Edit provider definition").click());
    const input = document.querySelector<HTMLInputElement>("#provider-editor-name");
    const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
    if (!input || !descriptor?.set) throw new Error("Missing provider name");
    input.focus();
    await act(async () =>
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      ),
    );
    expect(document.body.textContent).toContain("Provider and model configuration");
    expect(document.querySelector('[aria-label="Provider configuration editor"]')).toBeTruthy();
    expect(document.activeElement).toBe(button("Edit provider definition"));
    await act(async () => button("Edit provider definition").click());
    const draft = document.querySelector<HTMLInputElement>("#provider-editor-name");
    if (!draft) throw new Error("Missing reopened editor");
    await act(async () => {
      descriptor.set?.call(draft, "Draft");
      draft.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => button("Close").click());
    expect(document.body.textContent).toContain("Discard the unsaved draft?");
    button("Keep editing").focus();
    await act(async () =>
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "c", altKey: true, bubbles: true, cancelable: true }),
      ),
    );
    expect(document.body.textContent).not.toContain("Discard the unsaved draft?");
    expect(draft.value).toBe("Draft");
    draft.focus();
    await act(async () =>
      draft.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      ),
    );
    expect(document.body.textContent).toContain("Discard the unsaved draft?");
    await act(async () => button("Keep editing").click());
    expect(draft.value).toBe("Draft");
    draft.focus();
    await act(async () =>
      draft.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      ),
    );
    await act(async () => button("Discard draft").click());
    await act(async () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
    expect(document.activeElement).toBe(button("Edit provider definition"));
  } finally {
    await act(async () => root.unmount());
    element.remove();
    vi.clearAllMocks();
  }
});

it.each(["Close", "Escape"])(
  "confirms an edited draft before %s cancels sign-in and retains it on failure",
  async (dismissal) => {
    vi.useFakeTimers();
    const setup: ProviderSetupState = {
      providers: [{ id: "local", name: "Local", status: { configured: true }, methods: [] }],
      flow: null,
    };
    let deferNextLoad = false;
    let releaseStaleLoad: (() => void) | undefined;
    vi.mocked(loadProviderSetup).mockImplementation(async () => {
      const snapshot = structuredClone(setup);
      if (deferNextLoad) {
        deferNextLoad = false;
        await new Promise<void>((resolve) => {
          releaseStaleLoad = resolve;
        });
      }
      return snapshot;
    });
    vi.mocked(loadProviderEditor).mockResolvedValue({
      revision: "rev",
      config: { providers: { local: { name: "Local" } } },
      models: [],
      registeredProviders: ["local"],
    });
    let fail = true;
    let race = false;
    vi.mocked(sendProviderAction).mockImplementation(async (action) => {
      if (action.type === "cancel" && fail) {
        fail = false;
        throw new Error("offline");
      }
      if (action.type === "cancel" && setup.flow) {
        setup.flow.status = "canceled";
        if (race) {
          race = false;
          deferNextLoad = true;
        }
        return structuredClone(setup.flow);
      }
    });
    const element = document.createElement("div");
    document.body.append(element);
    const root = createRoot(element);
    async function dismiss() {
      if (dismissal === "Close") await act(async () => button("Close").click());
      else
        await act(async () =>
          document.activeElement?.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
          ),
        );
    }
    try {
      await act(async () => root.render(<ProviderSetupDialog />));
      await act(async () => button("Provider management").click());
      await act(async () => button("Add provider").click());
      const select = document.querySelector<HTMLSelectElement>("#provider-selection");
      if (!select) throw new Error("Missing provider selector");
      await act(async () => {
        select.value = "local";
        select.dispatchEvent(new Event("change", { bubbles: true }));
      });
      await act(async () => button("Edit providers and models").click());
      await act(async () => button("Edit provider definition").click());
      const input = document.querySelector<HTMLInputElement>("#provider-editor-name");
      const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
      if (!input || !descriptor?.set) throw new Error("Missing provider name");
      await act(async () => {
        descriptor.set?.call(input, "Draft");
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      setup.flow = {
        id: "active",
        provider: "local",
        operation: "oauth",
        status: "working",
        notices: [],
      };
      await act(async () => vi.advanceTimersByTimeAsync(1000));
      input.focus();
      await dismiss();
      expect(document.body.textContent).toContain("Discard the unsaved draft?");
      await act(async () => button("Keep editing").click());
      expect(
        vi.mocked(sendProviderAction).mock.calls.some(([action]) => action.type === "cancel"),
      ).toBe(false);
      expect(input.value).toBe("Draft");
      await dismiss();
      await act(async () => button("Discard draft").click());
      expect(document.body.textContent).toContain("could not be completed");
      expect(input.value).toBe("Draft");
      expect(document.querySelector('[aria-label="Provider configuration editor"]')).toBeTruthy();
      race = true;
      await dismiss();
      await act(async () => button("Discard draft").click());
      if (!releaseStaleLoad) throw new Error("Missing delayed cancellation refresh");
      setup.flow = {
        id: "new-flow",
        provider: "local",
        operation: "oauth",
        status: "working",
        notices: [],
      };
      await act(async () => vi.advanceTimersByTimeAsync(1000));
      await act(async () => releaseStaleLoad?.());
      expect(document.querySelector('[aria-label="Provider configuration editor"]')).toBeTruthy();
      expect(input.value).toBe("Draft");
      expect(document.body.textContent).toContain("could not be completed");
      await dismiss();
      await act(async () => button("Discard draft").click());
      expect(sendProviderAction).toHaveBeenCalledWith({
        type: "cancel",
        id: "new-flow",
        waitForCompletion: true,
      });
      expect(document.querySelector('[aria-label="Provider configuration editor"]')).toBeNull();
      expect(document.querySelector('[role="dialog"]')).toBeTruthy();
    } finally {
      await act(async () => root.unmount());
      element.remove();
      vi.mocked(sendProviderAction).mockResolvedValue(undefined);
      vi.useRealTimers();
      vi.clearAllMocks();
    }
  },
);
