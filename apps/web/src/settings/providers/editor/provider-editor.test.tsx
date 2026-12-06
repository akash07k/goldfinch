// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { announceForeground } from "../../../feedback/foreground-announcement";
import { toastForeground } from "../../../feedback/foreground-toast";
import { HttpError } from "../../../platform/http";
import { discoverProviderModels, loadProviderEditor, sendProviderEdit } from "../provider-api";
import { ProviderEditor } from "./provider-editor";

vi.mock("../../../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
vi.mock("../../../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
vi.mock("../provider-api", () => ({
  loadProviderEditor: vi.fn(),
  sendProviderEdit: vi.fn(),
  discoverProviderModels: vi.fn(),
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const state = {
  revision: "rev",
  config: {
    providers: {
      local: { name: "Original", baseUrl: "http://localhost:1234", api: "openai-completions" },
    },
  },
  models: [],
  registeredProviders: ["local"],
};

it.each([
  ["complete", "new-revision"],
  ["pending", "new-revision"],
  ["complete", "rev"],
  ["pending", "rev"],
])(
  "invalidates %s discovery results when configuration reloads to %s",
  async (timing, revision) => {
    let finishDiscovery!: (value: { models: { id: string; name: string }[] }) => void;
    const pending = new Promise<{ models: { id: string; name: string }[] }>((resolve) => {
      finishDiscovery = resolve;
    });
    const previous = { models: [{ id: "old", name: "Old" }] };
    vi.mocked(discoverProviderModels).mockReturnValueOnce(
      timing === "complete" ? Promise.resolve(previous) : pending,
    );
    vi.mocked(loadProviderEditor)
      .mockResolvedValueOnce(state)
      .mockResolvedValueOnce({ ...state, revision });
    const element = document.createElement("div");
    document.body.append(element);
    const root = createRoot(element);
    try {
      await act(async () =>
        root.render(
          <ProviderEditor
            provider="local"
            storedCredential={false}
            blocked={false}
            changed={() => {}}
            close={() => {}}
          />,
        ),
      );
      await act(async () => button(element, "Discover models").click());
      if (timing === "complete") expect(element.textContent).toContain("Old (old)");
      await act(async () => button(element, "Reload configuration").click());
      await act(async () => finishDiscovery(previous));
      expect(element.textContent).not.toContain("Old (old)");
      expect(element.querySelector('[aria-label="Add discovered model old"]')).toBeNull();
    } finally {
      await act(async () => root.unmount());
      element.remove();
      vi.clearAllMocks();
    }
  },
);

it("keeps reload focused while pending and reports success without stealing focus", async () => {
  let finish!: (value: typeof state) => void;
  const pending = new Promise<typeof state>((resolve) => {
    finish = resolve;
  });
  vi.mocked(loadProviderEditor).mockResolvedValueOnce(state).mockReturnValueOnce(pending);
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  try {
    await act(async () =>
      root.render(
        <ProviderEditor
          provider="local"
          storedCredential
          blocked={false}
          changed={() => {}}
          close={() => {}}
        />,
      ),
    );
    const reload = button(element, "Reload configuration");
    const other = element.querySelector<HTMLHeadingElement>("h3");
    if (!other) throw new Error("Missing editor heading");
    reload.focus();
    await act(async () => reload.click());
    expect(document.activeElement).toBe(reload);
    expect(reload.disabled).toBe(false);
    expect(reload.getAttribute("aria-disabled")).toBe("true");
    other.focus();
    await act(async () => finish(state));
    expect(document.activeElement).toBe(other);
    expect(toastForeground).toHaveBeenCalledExactlyOnceWith(
      "Provider configuration reloaded.",
      "success",
    );
  } finally {
    await act(async () => root.unmount());
    element.remove();
    vi.clearAllMocks();
  }
});

it("reports a reload failure without announcing success", async () => {
  vi.mocked(loadProviderEditor)
    .mockResolvedValueOnce(state)
    .mockRejectedValueOnce(new Error("offline"));
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  try {
    await act(async () =>
      root.render(
        <ProviderEditor
          provider="local"
          storedCredential
          blocked={false}
          changed={() => {}}
          close={() => {}}
        />,
      ),
    );
    await act(async () => button(element, "Reload configuration").click());
    expect(element.textContent).toContain("Cannot load provider configuration.");
    expect(toastForeground).toHaveBeenCalledWith("Cannot load provider configuration.", "error");
    expect(announceForeground).not.toHaveBeenCalledWith("Cannot load provider configuration.");
  } finally {
    await act(async () => root.unmount());
    element.remove();
    vi.clearAllMocks();
  }
});

it("blocks stale configuration after a saved removal until reload succeeds", async () => {
  vi.mocked(sendProviderEdit).mockResolvedValueOnce(undefined);
  vi.mocked(loadProviderEditor)
    .mockResolvedValueOnce(state)
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({ ...state, config: { providers: {} } });
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  try {
    await act(async () =>
      root.render(
        <ProviderEditor
          provider="local"
          storedCredential
          blocked={false}
          changed={() => {}}
          close={() => {}}
        />,
      ),
    );
    await act(async () => button(element, "Remove provider definition").click());
    await act(async () => button(element, "Confirm removal").click());
    expect(element.textContent).toContain("The change was saved.");
    expect(element.textContent).toContain("Cannot load provider configuration.");
    for (const label of [
      "Add independent provider",
      "Edit provider definition",
      "Remove provider definition",
      "Add model manually",
    ])
      expect(button(element, label).disabled).toBe(true);
    await act(async () => button(element, "Reload configuration").click());
    expect(button(element, "Add independent provider").disabled).toBe(false);
    expect(element.textContent).not.toContain("Remove provider definition");
  } finally {
    await act(async () => root.unmount());
    element.remove();
    vi.mocked(loadProviderEditor).mockReset();
    vi.clearAllMocks();
  }
});

it("allows only safe definition removal when Pi could not refresh", async () => {
  const stale = {
    ...state,
    config: { providers: { local: 42 } },
    refreshError: "Cannot refresh Pi provider configuration.",
  };
  vi.mocked(loadProviderEditor).mockResolvedValue(stale);
  vi.mocked(sendProviderEdit).mockResolvedValue(undefined);
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  try {
    await act(async () =>
      root.render(
        <ProviderEditor
          provider="local"
          storedCredential
          blocked={false}
          changed={() => {}}
          close={() => {}}
        />,
      ),
    );
    expect(element.textContent).toContain(stale.refreshError);
    expect(button(element, "Add independent provider").disabled).toBe(true);
    await act(async () => button(element, "Remove provider definition").click());
    expect(element.textContent).toContain("Also remove the separate stored credential");
    await act(async () => button(element, "Confirm removal").click());
    expect(sendProviderEdit).toHaveBeenCalledWith({
      type: "remove-provider",
      revision: "rev",
      provider: "local",
      removeCredential: false,
    });
  } finally {
    await act(async () => root.unmount());
    element.remove();
    vi.clearAllMocks();
  }
});

it("reports an incomplete reload without a success toast", async () => {
  const message = "Cannot refresh Pi provider configuration.";
  vi.mocked(loadProviderEditor)
    .mockResolvedValueOnce(state)
    .mockResolvedValueOnce({ ...state, refreshError: message });
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  try {
    await act(async () =>
      root.render(
        <ProviderEditor
          provider="local"
          storedCredential={false}
          blocked={false}
          changed={() => {}}
          close={() => {}}
        />,
      ),
    );
    await act(async () => button(element, "Reload configuration").click());
    expect(toastForeground).toHaveBeenCalledWith(message, "error");
    expect(announceForeground).not.toHaveBeenCalledWith(message);
    expect(button(element, "Edit provider definition").disabled).toBe(true);
  } finally {
    await act(async () => root.unmount());
    element.remove();
    vi.clearAllMocks();
  }
});

function button(element: HTMLElement, label: string) {
  const found = [...element.querySelectorAll("button")].find((item) => item.textContent === label);
  if (!found) throw new Error(`Missing ${label} button`);
  return found;
}

it("retains a provider draft after an external-edit conflict", async () => {
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  vi.mocked(loadProviderEditor).mockResolvedValue(state);
  vi.mocked(sendProviderEdit).mockRejectedValueOnce(
    new HttpError("The file changed outside Goldfinch.", 409, "provider-editor-conflict"),
  );
  try {
    await act(async () =>
      root.render(
        <ProviderEditor
          provider="local"
          storedCredential
          blocked={false}
          changed={() => {}}
          close={() => {}}
        />,
      ),
    );
    await act(async () => button(element, "Edit provider definition").click());
    const name = element.querySelector<HTMLInputElement>("#provider-editor-name");
    const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
    if (!name || !descriptor?.set) throw new Error("Missing name field");
    await act(async () => {
      descriptor.set!.call(name, "Unsaved draft");
      name.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () =>
      element
        .querySelector("form")
        ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    expect(element.textContent).toContain("The file changed outside Goldfinch.");
    expect(name.value).toBe("Unsaved draft");
    expect(sendProviderEdit).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "save-provider",
        revision: "rev",
        fields: { name: "Unsaved draft" },
      }),
    );
  } finally {
    await act(async () => root.unmount());
    element.remove();
  }
});

