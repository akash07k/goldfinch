// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { ProviderSetupState } from "contracts";
import { expect, it, vi } from "vite-plus/test";
import { loadProviderSetup, sendProviderAction } from "./provider-api";
import { ProviderSelection } from "./provider-selection";
import { ProviderSetupDialog } from "./provider-setup-dialog";

vi.mock("./provider-api", () => ({ loadProviderSetup: vi.fn(), sendProviderAction: vi.fn() }));
vi.mock("../../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
vi.mock("../../feedback/foreground-announcement", () => ({
  announceForeground: vi.fn(),
  isForeground: () => true,
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("keeps sign-in actions clear when provider method names are empty", async () => {
  const provider: ProviderSetupState["providers"][number] = {
    id: "custom",
    name: "Custom",
    status: { configured: false },
    methods: [
      { type: "api_key", name: "" },
      { type: "oauth", name: " " },
    ],
  };
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <ProviderSelection
          providers={[provider]}
          providerId={provider.id}
          provider={provider}
          working={false}
          unavailable={false}
          selection={null}
          methods={null}
          editorButton={null}
          returnFocus={null}
          editorStart="overview"
          back={() => {}}
          select={() => {}}
          edit={() => {}}
          act={() => {}}
        />,
      ),
    );
    const buttons = [...container.querySelectorAll("button")].map((button) => button.textContent);
    expect(buttons).toContain("Sign in with API key");
    expect(buttons).toContain("Sign in with an account");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it.each([
  ["github-copilot", "GitHub Copilot", "GitHub Copilot token", false],
  ["radius", "Radius", "Radius API key", false],
  ["github-copilot", "GitHub Copilot", "GitHub Copilot token", true],
  ["radius", "Radius", "Radius API key", true],
] as const)("names %s actions (%s, %s; stored: %s)", async (id, name, keyName, stored) => {
  const state: ProviderSetupState = {
    providers: [
      {
        id,
        name,
        status: stored ? { configured: true, source: "stored" } : { configured: false },
        methods: [
          { type: "api_key", name: keyName },
          { type: "oauth", name },
        ],
      },
    ],
    flow: null,
  };
  vi.mocked(loadProviderSetup).mockResolvedValue(state);
  vi.mocked(sendProviderAction).mockResolvedValue("complete");
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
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
    if (stored) {
      const manage = document.querySelector<HTMLButtonElement>(
        `[aria-label="Manage ${name} (${id})"]`,
      );
      if (!manage) throw new Error("Missing provider management button");
      await act(async () => manage.click());
    } else await act(async () => button("Add provider").click());
    const select = document.querySelector<HTMLSelectElement>("#provider-selection");
    if (!select) throw new Error("Missing provider catalog");
    await act(async () => {
      select.value = id;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const prefix = stored ? "Replace or switch: " : "";
    const apiKey = button(`${prefix}Sign in with API key (${keyName})`);
    const account = button(`${prefix}Sign in with an account (${name})`);
    expect(apiKey.getAttribute("aria-label") ?? apiKey.textContent).toBe(
      `${prefix}Sign in with API key (${keyName})`,
    );
    expect(account.getAttribute("aria-label") ?? account.textContent).toBe(
      `${prefix}Sign in with an account (${name})`,
    );
    await act(async () => apiKey.click());
    expect(sendProviderAction).toHaveBeenCalledWith({
      type: "login",
      provider: id,
      method: "api_key",
    });
    await act(async () => account.click());
    expect(sendProviderAction).toHaveBeenCalledWith({
      type: "login",
      provider: id,
      method: "oauth",
    });
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  }
});

it.each([
  ["Close", "canceled"],
  ["Escape", "canceled"],
  ["Close", "failed"],
  ["Escape", "complete"],
] as const)("%s keeps the manager open until sign-in settles as %s", async (dismissal, status) => {
  const state: ProviderSetupState = {
    providers: [{ id: "local", name: "Local", status: { configured: false }, methods: [] }],
    flow: {
      id: "flow",
      provider: "local",
      operation: "oauth",
      status: "working",
      notices: [],
    },
  };
  let settle!: () => void;
  const pending = new Promise<NonNullable<ProviderSetupState["flow"]>>((resolve) => {
    settle = () => {
      if (!state.flow) throw new Error("Missing provider flow");
      state.flow.status = status;
      if (status === "failed")
        state.flow.message = "Credentials changed, but model refresh failed.";
      resolve(structuredClone(state.flow));
    };
  });
  vi.mocked(loadProviderSetup).mockImplementation(async () => structuredClone(state));
  vi.mocked(sendProviderAction).mockImplementation(async (action) =>
    action.type === "cancel" ? pending : action.type === "refresh" ? "complete" : undefined,
  );
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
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
    const close = button("Close");
    close.focus();
    await act(async () => {
      if (dismissal === "Close") close.click();
      else close.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(sendProviderAction).toHaveBeenCalledWith({
      type: "cancel",
      id: "flow",
      waitForCompletion: true,
    });
    expect(document.querySelector('[role="dialog"]')).toBeTruthy();
    expect(document.body.textContent).not.toContain("Sign in canceled");
    const title = document.querySelector<HTMLElement>('[role="dialog"] h2');
    if (!title) throw new Error("Missing dialog title");
    const movedFocus = dismissal === "Close" && status === "canceled";
    if (movedFocus) title.focus();
    await act(async () => settle());
    expect(document.querySelector('[role="dialog"]')).toBeTruthy();
    const selection = document.querySelector("#provider-selection");
    expect(selection).toBeTruthy();
    expect(document.activeElement).toBe(movedFocus ? title : selection);
    const operation = document.querySelector('[aria-label="Provider operation"]');
    expect(operation?.textContent).toContain(
      status === "canceled" ? "Canceled." : status === "complete" ? "Complete." : "Failed.",
    );
    if (status === "failed")
      expect(document.body.textContent).toContain("Credentials changed, but model refresh failed.");
    await act(async () =>
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      ),
    );
    expect(document.querySelector('[role="dialog"]')).toBeTruthy();
    expect(document.body.textContent).toContain("Configured providers");
    expect(document.querySelector("#provider-selection")).toBeNull();
  } finally {
    settle();
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  }
});

it("keeps a pending provider response and its error visible after an outside press", async () => {
  const state: ProviderSetupState = {
    providers: [{ id: "local", name: "Local", status: { configured: false }, methods: [] }],
    flow: {
      id: "flow",
      provider: "local",
      operation: "api_key",
      status: "working",
      prompt: { type: "secret", id: "prompt", message: "API key" },
      notices: [],
    },
  };
  let rejectResponse!: (error: Error) => void;
  const response = new Promise<never>((_, reject) => {
    rejectResponse = reject;
  });
  vi.mocked(loadProviderSetup).mockImplementation(async () => structuredClone(state));
  vi.mocked(sendProviderAction).mockImplementation(async (action) =>
    action.type === "respond" ? response : "complete",
  );
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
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
    const input = document.querySelector<HTMLInputElement>("#provider-answer");
    const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
    if (!input || !descriptor?.set) throw new Error("Missing provider prompt");
    await act(async () => {
      descriptor.set?.call(input, "fixture-secret");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => button("Continue").click());
    expect(sendProviderAction).toHaveBeenCalledWith({
      type: "respond",
      id: "flow",
      promptId: "prompt",
      value: "fixture-secret",
    });
    const backdrop = document.querySelector<HTMLElement>('[data-slot="dialog-overlay"]');
    if (!backdrop) throw new Error("Missing dialog backdrop");
    const pressOutside = () =>
      act(async () => {
        backdrop.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));
        backdrop.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }));
        backdrop.dispatchEvent(new MouseEvent("click", { bubbles: true, button: 0 }));
      });
    await pressOutside();
    expect(document.querySelector('[role="dialog"]')).toBeTruthy();
    expect(document.body.textContent).toContain("Wait for the provider operation to finish.");
    await act(async () => rejectResponse(new Error("Fixture provider request failed.")));
    expect(document.body.textContent).toContain(
      "The provider action could not be completed. Check its current status.",
    );
    expect(document.querySelector<HTMLInputElement>("#provider-answer")?.value).toBe(
      "fixture-secret",
    );
    await pressOutside();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(sendProviderAction).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "cancel" }),
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  }
});

it("shows configured providers, manages stored authentication, and offers the full catalog", async () => {
  const state: ProviderSetupState = {
    providers: [
      {
        id: "stored",
        name: "Stored",
        status: { configured: true, source: "stored" },
        methods: [{ type: "api_key", name: "API key" }],
      },
      {
        id: "external",
        name: "External",
        status: { configured: true, source: "environment", label: "EXTERNAL_KEY" },
        methods: [{ type: "oauth", name: "Sign in with External" }],
      },
      {
        id: "local",
        name: "Local",
        status: { configured: false },
        methods: [],
        hasDefinition: true,
      },
      { id: "other", name: "Other", status: { configured: false }, methods: [] },
    ],
    flow: null,
  };
  vi.mocked(loadProviderSetup).mockResolvedValue(state);
  vi.mocked(sendProviderAction).mockResolvedValue("complete");
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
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
    const dialog = document.querySelector('[role="dialog"]');
    if (!dialog) throw new Error("Missing provider manager");
    expect(dialog.textContent).toContain("Stored (stored) — Configured: auth.json.");
    expect(dialog.textContent).toContain("External (external) — Configured: environment");
    expect(dialog.textContent).toContain("Local (local)");
    expect(dialog.textContent).not.toContain("Other (other)");
    expect(dialog.textContent).not.toContain("Closing this dialog does not cancel");
    const manage = dialog.querySelector<HTMLButtonElement>('[aria-label="Manage Stored (stored)"]');
    if (!manage) throw new Error("Missing provider action");
    manage.focus();
    await act(async () => manage.click());
    let select = document.querySelector<HTMLSelectElement>("#provider-selection");
    expect(select?.value).toBe("stored");
    expect(document.activeElement).toBe(select);
    expect(dialog.textContent).toContain("Replace or switch: Sign in with API key");
    expect(button("Remove stored credential")).toBeTruthy();
    await act(async () => button("Back to providers").click());
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Manage Stored (stored)");
    await act(async () => button("Add provider").click());
    select = document.querySelector<HTMLSelectElement>("#provider-selection");
    expect(select?.textContent).toContain("Other (other)");
    expect(document.activeElement).toBe(select);
    if (!select) throw new Error("Missing provider catalog");
    await act(async () => {
      select.value = "external";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(dialog.textContent).toContain("A stored credential can take precedence");
    expect(button("Sign in with External (account)")).toBeTruthy();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  }
});

it("returns from provider selection to its opener before Escape closes the manager", async () => {
  const state: ProviderSetupState = {
    providers: [{ id: "local", name: "Local", status: { configured: true }, methods: [] }],
    flow: null,
  };
  vi.mocked(loadProviderSetup).mockImplementation(async () => structuredClone(state));
  vi.mocked(sendProviderAction).mockResolvedValue("complete");
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const button = (text: string) => {
    const found = [...document.querySelectorAll("button")].find(
      (item) => item.textContent === text,
    );
    if (!found) throw new Error(`Missing ${text}`);
    return found;
  };
  const escape = async () => {
    if (!(document.activeElement instanceof HTMLElement)) throw new Error("Missing focus");
    await act(async () =>
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      ),
    );
  };
  try {
    await act(async () => root.render(<ProviderSetupDialog />));
    await act(async () => button("Provider management").click());
    const manage = document.querySelector<HTMLButtonElement>('[aria-label="Manage Local (local)"]');
    if (!manage) throw new Error("Missing manage button");
    await act(async () => manage.click());
    await escape();
    expect(document.querySelector('[role="dialog"]')).toBeTruthy();
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Manage Local (local)");
    await act(async () =>
      document.querySelector<HTMLButtonElement>('[aria-label="Manage Local (local)"]')?.click(),
    );
    state.providers = [];
    await act(async () => button("Refresh providers").click());
    await escape();
    expect(document.activeElement?.textContent).toBe("Configured providers");
    await act(async () => button("Add provider").click());
    await escape();
    expect(document.activeElement?.textContent).toBe("Add provider");
    await escape();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  }
});

it("offers removal for a credential missing from the runtime status", async () => {
  vi.mocked(loadProviderSetup).mockResolvedValue({
    providers: [
      {
        id: "stale",
        name: "Stale",
        hasStoredCredential: true,
        status: { configured: true, source: "environment" },
        methods: [],
      },
    ],
    flow: null,
  });
  vi.mocked(sendProviderAction).mockResolvedValue("complete");
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<ProviderSetupDialog />));
    const buttons = () => [...document.querySelectorAll("button")];
    await act(async () =>
      buttons()
        .find((button) => button.textContent === "Provider management")
        ?.click(),
    );
    expect(document.body.textContent).toContain("Configured: environment");
    expect(document.body.textContent).toContain(
      "A stored credential exists; its status is unconfirmed.",
    );
    await act(async () =>
      buttons()
        .find((button) => button.getAttribute("aria-label") === "Manage Stale (stale)")
        ?.click(),
    );
    expect(buttons().some((button) => button.textContent === "Remove stored credential")).toBe(
      true,
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  }
});
