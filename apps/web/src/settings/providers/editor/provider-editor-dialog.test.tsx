// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { ProviderEditorState, ProviderSetupState } from "contracts";
import { expect, it, vi } from "vite-plus/test";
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
        expect(button("Confirm removal").disabled).toBe(true);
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

