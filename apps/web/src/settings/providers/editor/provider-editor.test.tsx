// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { unavailable } from "../../../test-support/unavailable";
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
      expect(unavailable(button(element, label))).toBe(true);
    await act(async () => button(element, "Reload configuration").click());
    expect(unavailable(button(element, "Add independent provider"))).toBe(false);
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
    expect(unavailable(button(element, "Add independent provider"))).toBe(true);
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
    expect(unavailable(button(element, "Edit provider definition"))).toBe(true);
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

it("returns to the opener after save and reload when focus remains in the editor", async () => {
  let finishLoad!: (value: typeof state) => void;
  vi.mocked(sendProviderEdit).mockResolvedValueOnce(undefined);
  vi.mocked(loadProviderEditor)
    .mockResolvedValueOnce(state)
    .mockReturnValueOnce(
      new Promise<typeof state>((resolve) => {
        finishLoad = resolve;
      }),
    );
  const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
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
    await act(async () => button(element, "Edit provider definition").click());
    const form = element.querySelector("form");
    const input = element.querySelector<HTMLInputElement>("#provider-editor-name");
    if (!form || !input) throw new Error("Missing editor form");
    input.focus();
    await act(async () =>
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    expect(document.activeElement).toBe(button(element, "Save provider"));
    await act(async () => finishLoad(state));
    expect(document.activeElement).toBe(button(element, "Edit provider definition"));
  } finally {
    await act(async () => root.unmount());
    focused.mockRestore();
    element.remove();
    vi.clearAllMocks();
  }
});

it.each([
  ["provider", "Edit provider definition", "#provider-editor-name", "Save provider"],
  ["model", "Add model manually", "#model-editor-id", "Save model"],
])(
  "locks the %s draft during save and retains it after failure",
  async (_kind, open, selector, saveLabel) => {
    let rejectSave!: (reason: Error) => void;
    vi.mocked(sendProviderEdit).mockReturnValueOnce(
      new Promise<void>((_, reject) => {
        rejectSave = reject;
      }),
    );
    vi.mocked(loadProviderEditor).mockResolvedValue(state);
    const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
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
      await act(async () => button(element, open).click());
      const input = element.querySelector<HTMLInputElement>(selector);
      const form = element.querySelector("form");
      const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
      if (!input || !form || !descriptor?.set) throw new Error("Missing editor form");
      await act(async () => {
        descriptor.set?.call(input, "Draft");
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      input.focus();
      await act(async () =>
        form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
      );
      for (const field of form.querySelectorAll("input, select, textarea"))
        expect(field.matches(":disabled")).toBe(true);
      expect(document.activeElement).toBe(button(element, saveLabel));
      await act(async () => rejectSave(new Error("offline")));
      expect(input.value).toBe("Draft");
      expect(input.matches(":disabled")).toBe(false);
      expect(element.textContent).toContain("Cannot save provider configuration.");
    } finally {
      await act(async () => root.unmount());
      focused.mockRestore();
      element.remove();
      vi.clearAllMocks();
    }
  },
);

it.each([
  ["provider", "Edit provider definition", "#provider-editor-name"],
  ["model", "Add model manually", "#model-editor-id"],
])("does not steal focus after a delayed %s save", async (_kind, open, selector) => {
  let finishSave!: () => void;
  vi.mocked(sendProviderEdit).mockReturnValueOnce(
    new Promise<void>((resolve) => {
      finishSave = resolve;
    }),
  );
  vi.mocked(loadProviderEditor).mockResolvedValue(state);
  const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const outside = document.createElement("button");
  outside.textContent = "Close";
  const element = document.createElement("div");
  document.body.append(outside, element);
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
    await act(async () => button(element, open).click());
    const input = element.querySelector<HTMLInputElement>(selector);
    const form = element.querySelector("form");
    const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
    if (!input || !form || !descriptor?.set) throw new Error("Missing editor form");
    await act(async () => {
      descriptor.set?.call(input, "Draft");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () =>
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    outside.focus();
    await act(async () => finishSave());
    expect(element.textContent).toContain("Provider and model configuration");
    expect(document.activeElement).toBe(outside);
  } finally {
    await act(async () => root.unmount());
    focused.mockRestore();
    outside.remove();
    element.remove();
    vi.clearAllMocks();
  }
});

it.each([
  ["provider", "Edit provider definition", "#provider-editor-name", "Original"],
  ["model", "Add model manually", "#model-editor-id", ""],
])("confirms before discarding an edited %s draft", async (_kind, open, selector, original) => {
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  vi.mocked(loadProviderEditor).mockResolvedValue(state);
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
    await act(async () => button(element, open).click());
    let input = element.querySelector<HTMLInputElement>(selector);
    const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
    if (!input || !descriptor?.set) throw new Error("Missing editor field");
    const edit = async (value: string) =>
      act(async () => {
        descriptor.set?.call(input, value);
        input?.dispatchEvent(new Event("input", { bubbles: true }));
      });
    await edit("Draft");
    input.focus();
    await act(async () => button(element, "Cancel").click());
    expect(document.body.textContent).toContain("Discard the unsaved draft?");
    await act(async () => button(document.body, "Keep editing").click());
    expect(input.value).toBe("Draft");
    expect(document.activeElement).toBe(input);
    await act(async () => button(element, "Cancel").click());
    await act(async () => button(document.body, "Discard draft").click());
    expect(element.textContent).toContain("Provider and model configuration");
    expect(document.activeElement).toBe(button(element, open));
    await act(async () => button(element, open).click());
    input = element.querySelector<HTMLInputElement>(selector);
    if (!input) throw new Error("Missing reopened editor field");
    await edit("Draft");
    await edit(original);
    await act(async () => button(element, "Cancel").click());
    expect(document.body.textContent).not.toContain("Discard the unsaved draft?");
    expect(element.textContent).toContain("Provider and model configuration");
  } finally {
    await act(async () => root.unmount());
    element.remove();
    vi.clearAllMocks();
  }
});

it("requires confirmation and keeps the separate credential by default", async () => {
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  const changed = vi.fn();
  vi.mocked(loadProviderEditor).mockResolvedValue(state);
  vi.mocked(sendProviderEdit).mockResolvedValueOnce(undefined);
  try {
    await act(async () =>
      root.render(
        <ProviderEditor
          provider="local"
          storedCredential
          blocked={false}
          changed={changed}
          close={() => {}}
        />,
      ),
    );
    await act(async () => button(element, "Remove provider definition").click());
    const checkbox = element.querySelector<HTMLInputElement>("#remove-provider-credential");
    if (!checkbox) throw new Error("Missing credential option");
    expect(checkbox.checked).toBe(false);
    expect(element.textContent).toContain("does not revoke it remotely");
    expect(element.textContent).toContain("conversations may still refer");
    await act(async () => button(element, "Confirm removal").click());
    expect(sendProviderEdit).toHaveBeenCalledWith({
      type: "remove-provider",
      revision: "rev",
      provider: "local",
      removeCredential: false,
    });
    expect(changed).toHaveBeenCalledWith("local");
  } finally {
    await act(async () => root.unmount());
    element.remove();
  }
});

it("removes the stored credential only when explicitly selected", async () => {
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  vi.mocked(loadProviderEditor).mockResolvedValue(state);
  vi.mocked(sendProviderEdit).mockResolvedValueOnce(undefined);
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
    const checkbox = element.querySelector<HTMLInputElement>("#remove-provider-credential");
    if (!checkbox) throw new Error("Missing credential option");
    await act(async () => checkbox.click());
    await act(async () => button(element, "Confirm removal").click());
    expect(sendProviderEdit).toHaveBeenLastCalledWith({
      type: "remove-provider",
      revision: "rev",
      provider: "local",
      removeCredential: true,
    });
  } finally {
    await act(async () => root.unmount());
    element.remove();
  }
});
