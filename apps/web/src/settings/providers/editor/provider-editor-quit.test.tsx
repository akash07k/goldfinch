// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { unavailable } from "../../../test-support/unavailable";
import { installQuitDraftBridge } from "../../../platform/quit-draft";
import { toastForeground } from "../../../feedback/foreground-toast";
import {
  loadProviderEditor,
  loadProviderSetup,
  sendProviderAction,
  sendProviderEdit,
} from "../provider-api";
import { ProviderEditor } from "./provider-editor";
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
  loadProviderEditor: vi.fn(),
  loadProviderSetup: vi.fn(),
  sendProviderAction: vi.fn(),
  sendProviderEdit: vi.fn(),
  discoverProviderModels: vi.fn(),
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const state = {
  revision: "rev",
  config: { providers: {} },
  models: [],
  registeredProviders: [],
};

async function fixture() {
  vi.mocked(loadProviderEditor).mockResolvedValue(state);
  const reply = vi.fn().mockResolvedValue(undefined);
  const dispose = installQuitDraftBridge(reply);
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  await act(async () =>
    root.render(
      <ProviderEditor
        provider=""
        storedCredential={false}
        blocked={false}
        changed={vi.fn()}
        close={vi.fn()}
        start="new-provider"
      />,
    ),
  );
  const input = element.querySelector<HTMLInputElement>("#provider-editor-id");
  if (!input) throw new Error("Missing provider ID input");
  return {
    input,
    element,
    reply,
    change: async (value: string) =>
      act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
          input,
          value,
        );
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }),
    quit: async (request: string) =>
      act(async () =>
        window.dispatchEvent(new CustomEvent("goldfinch:prepare-quit", { detail: request })),
      ),
    release: async (request: string) =>
      act(async () =>
        window.dispatchEvent(new CustomEvent("goldfinch:release-quit", { detail: request })),
      ),
    cleanup: async () => {
      dispose();
      await act(async () => root.unmount());
      element.remove();
      vi.resetAllMocks();
    },
  };
}

it("blocks Quit when a provider draft contains unsaved edits", async () => {
  const app = await fixture();
  try {
    await app.change("local");
    await app.quit("dirty");
    expect(app.reply).toHaveBeenCalledWith(
      "dirty",
      "Save or discard the provider configuration draft before quitting.",
      [],
    );
    expect(app.input.value).toBe("local");
  } finally {
    await app.release("dirty");
    await app.cleanup();
  }
});

it("pauses a clean provider editor during Quit and resumes it on cancellation", async () => {
  const app = await fixture();
  try {
    await app.quit("clean");
    expect(app.reply).toHaveBeenCalledWith("clean", null, []);
    expect(unavailable(app.input)).toBe(true);
    await app.release("clean");
    expect(unavailable(app.input)).toBe(false);
  } finally {
    await app.cleanup();
  }
});

it("blocks Quit while a provider save is still in flight", async () => {
  const app = await fixture();
  let finish!: () => void;
  vi.mocked(sendProviderEdit).mockReturnValue(new Promise<void>((resolve) => (finish = resolve)));
  try {
    await app.change("local");
    const save = [...app.element.querySelectorAll("button")].find(
      (item) => item.textContent === "Save provider",
    );
    if (!save) throw new Error("Missing provider save action");
    await act(async () => save.click());
    await app.quit("saving");
    expect(app.reply).toHaveBeenCalledWith(
      "saving",
      "Wait for the provider configuration operation to finish before quitting.",
      [],
    );
    await app.release("saving");
    await act(async () => finish());
  } finally {
    await app.cleanup();
  }
});

it("protects the editor opened through provider management", async () => {
  vi.mocked(loadProviderEditor).mockResolvedValue(state);
  vi.mocked(loadProviderSetup).mockResolvedValue({ providers: [], flow: null });
  vi.mocked(sendProviderAction).mockResolvedValue("complete");
  const reply = vi.fn().mockResolvedValue(undefined);
  const dispose = installQuitDraftBridge(reply);
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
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
    await act(async () => button("Add independent provider").click());
    const input = document.querySelector<HTMLInputElement>("#provider-editor-id");
    if (!input) throw new Error("Missing provider ID input");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        input,
        "local",
      );
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () =>
      window.dispatchEvent(new CustomEvent("goldfinch:prepare-quit", { detail: "manager" })),
    );
    expect(reply).toHaveBeenCalledWith(
      "manager",
      "Save or discard the provider configuration draft before quitting.",
      [],
    );
    expect(input.value).toBe("local");
  } finally {
    await act(async () =>
      window.dispatchEvent(new CustomEvent("goldfinch:release-quit", { detail: "manager" })),
    );
    dispose();
    await act(async () => root.unmount());
    element.remove();
    vi.resetAllMocks();
  }
});

it.each(["Close", "Escape", "Back to provider setup"] as const)(
  "dismisses a pending configuration reload with %s",
  async (method) => {
    let finish!: (value: typeof state) => void;
    vi.mocked(loadProviderSetup).mockResolvedValue({
      providers: [{ id: "local", name: "Local", status: { configured: true }, methods: [] }],
      flow: null,
    });
    vi.mocked(loadProviderEditor)
      .mockResolvedValueOnce(state)
      .mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    const element = document.createElement("div");
    document.body.append(element);
    const root = createRoot(element);
    const button = (text: string) => {
      const found = [...document.querySelectorAll("button")].find(
        (item) => item.textContent === text,
      );
      if (!found) throw new Error(`Missing ${text}`);
      return found;
    };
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
      await act(async () => button("Reload configuration").click());
      if (method === "Escape") {
        await act(async () =>
          document.activeElement?.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
          ),
        );
      } else {
        expect(unavailable(button(method))).toBe(false);
        await act(async () => button(method).click());
      }
      expect(document.querySelector('[aria-label="Provider configuration editor"]')).toBeNull();
      await act(async () => finish(state));
      expect(toastForeground).not.toHaveBeenCalledWith(
        "Provider configuration reloaded.",
        "success",
      );
    } finally {
      await act(async () => root.unmount());
      element.remove();
      vi.resetAllMocks();
    }
  },
);

it("ignores an abandoned reload without ending a newer reload", async () => {
  const pending: ((value: typeof state) => void)[] = [];
  vi.mocked(loadProviderEditor)
    .mockResolvedValueOnce(state)
    .mockImplementation(() => new Promise((resolve) => pending.push(resolve)));
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  const close = vi.fn();
  const button = (text: string) => {
    const found = [...element.querySelectorAll("button")].find((item) => item.textContent === text);
    if (!found) throw new Error(`Missing ${text}`);
    return found;
  };
  try {
    await act(async () =>
      root.render(
        <ProviderEditor
          provider=""
          storedCredential={false}
          blocked={false}
          changed={vi.fn()}
          close={close}
        />,
      ),
    );
    await act(async () => button("Reload configuration").click());
    await act(async () => button("Back to provider setup").click());
    expect(close).toHaveBeenCalledOnce();
    await act(async () => button("Reload configuration").click());
    expect(pending).toHaveLength(2);
    await act(async () => pending[0]!({ ...state, revision: "obsolete" }));
    expect(button("Reload configuration").getAttribute("aria-disabled")).toBe("true");
    expect(toastForeground).not.toHaveBeenCalledWith("Provider configuration reloaded.", "success");
    await act(async () => pending[1]!(state));
    expect(button("Reload configuration").getAttribute("aria-disabled")).not.toBe("true");
    expect(toastForeground).toHaveBeenCalledExactlyOnceWith(
      "Provider configuration reloaded.",
      "success",
    );
  } finally {
    await act(async () => root.unmount());
    element.remove();
    vi.resetAllMocks();
  }
});

it.each([
  ["overview", "stays"],
  ["overview", "moves"],
  ["new-provider", "stays"],
  ["new-provider", "moves"],
] as const)("focuses %s on entry without stealing moved focus (%s)", async (entry, focus) => {
  let finish!: (value: typeof state) => void;
  vi.mocked(loadProviderSetup).mockResolvedValue({
    providers: [{ id: "local", name: "Local", status: { configured: true }, methods: [] }],
    flow: null,
  });
  vi.mocked(loadProviderEditor).mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
  const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  const button = (text: string) => {
    const found = [...document.querySelectorAll("button")].find(
      (item) => item.textContent === text,
    );
    if (!found) throw new Error(`Missing ${text}`);
    return found;
  };
  try {
    await act(async () => root.render(<ProviderSetupDialog />));
    await act(async () => button("Provider management").click());
    await act(async () => button("Add provider").click());
    if (entry === "overview") {
      const select = document.querySelector<HTMLSelectElement>("#provider-selection");
      if (!select) throw new Error("Missing provider selector");
      await act(async () => {
        select.value = "local";
        select.dispatchEvent(new Event("change", { bubbles: true }));
      });
    }
    const opener = button(
      entry === "overview" ? "Edit providers and models" : "Add independent provider",
    );
    opener.focus();
    await act(async () => opener.click());
    const editor = document.querySelector<HTMLElement>(
      '[aria-label="Provider configuration editor"]',
    );
    expect(document.activeElement).toBe(editor);
    if (focus === "moves") button("Close").focus();
    await act(async () => finish(state));
    const expected =
      entry === "overview" ? editor?.querySelector("h3") : editor?.querySelector("input");
    expect(document.activeElement).toBe(focus === "moves" ? button("Close") : expected);
  } finally {
    await act(async () => root.unmount());
    focused.mockRestore();
    element.remove();
    vi.resetAllMocks();
  }
});
