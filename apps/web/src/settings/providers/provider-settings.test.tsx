// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { ProviderSetupState } from "contracts";
import { expect, it, vi } from "vite-plus/test";
import { unavailable } from "../../test-support/unavailable";
import { announceForeground } from "../../feedback/foreground-announcement";
import { toastForeground } from "../../feedback/foreground-toast";
import { loadProviderSetup, sendProviderAction } from "./provider-api";
import { ProviderSettings } from "./provider-settings";
import { ProviderSetupDialog } from "./provider-setup-dialog";

vi.mock("./provider-api", () => ({ loadProviderSetup: vi.fn(), sendProviderAction: vi.fn() }));
vi.mock("../../feedback/foreground-toast", () => ({ toastForeground: vi.fn(() => true) }));
vi.mock("../../feedback/foreground-announcement", () => ({
  announceForeground: vi.fn(),
  isForeground: () => true,
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("saves the automatic catalog setting and reports save failures", async () => {
  vi.mocked(loadProviderSetup).mockResolvedValue({ providers: [], flow: null });
  vi.mocked(sendProviderAction).mockResolvedValue("complete");
  const save = vi.fn().mockRejectedValueOnce(new Error("save failed")).mockResolvedValue(undefined);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const render = (enabled: boolean) => (
    <ProviderSettings
      available
      desktopAvailable
      automaticCatalogRefresh={enabled}
      saveAutomaticCatalogRefresh={save}
    />
  );
  try {
    await act(async () => root.render(render(true)));
    const checkbox = container.querySelector<HTMLInputElement>("#automatic-catalog-refresh");
    if (!checkbox) throw new Error("Missing automatic refresh setting");
    expect(checkbox.checked).toBe(true);
    await act(async () => checkbox.click());
    expect(save).toHaveBeenLastCalledWith(false);
    expect(checkbox.checked).toBe(true);
    expect(container.textContent).toContain(
      "Cannot save automatic catalog refresh setting: save failed",
    );
    expect(toastForeground).toHaveBeenCalledExactlyOnceWith(
      "Cannot save automatic catalog refresh setting: save failed",
      "error",
    );
    expect(announceForeground).not.toHaveBeenCalledWith(
      "Cannot save automatic catalog refresh setting: save failed",
    );
    await act(async () => checkbox.click());
    expect(save).toHaveBeenCalledTimes(2);
    expect(announceForeground).toHaveBeenCalledWith("Automatic catalog refresh off.");
    let finish!: () => void;
    save.mockReturnValueOnce(new Promise<void>((resolve) => (finish = resolve)));
    await act(async () => checkbox.click());
    expect(checkbox.checked).toBe(false);
    await act(async () => finish());
    await act(async () => root.render(render(false)));
    expect(checkbox.checked).toBe(false);
    expect(container.textContent).not.toContain("Cannot save automatic catalog refresh setting");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  }
});

it("lists configured and unresolved providers and opens the shared manager", async () => {
  const state: ProviderSetupState = {
    providers: [
      { id: "one", name: "One", status: { configured: true, source: "stored" }, methods: [] },
      {
        id: "two",
        name: "Two",
        status: { configured: true, source: "environment", label: "TWO_KEY" },
        methods: [],
      },
      {
        id: "three",
        name: "Three",
        status: { configured: false, source: "stored" },
        methods: [],
        unregistered: true,
      },
      { id: "four", name: "Four", status: { configured: false }, methods: [] },
      {
        id: "local",
        name: "Local",
        status: { configured: false },
        methods: [],
        hasDefinition: true,
      },
    ],
    flow: null,
  };
  vi.mocked(loadProviderSetup).mockImplementation(async () => structuredClone(state));
  vi.mocked(sendProviderAction).mockResolvedValue(undefined);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<ProviderSettings available desktopAvailable />));
    expect(container.textContent).toContain("One (one) — Configured: auth.json.");
    expect(container.textContent).toContain("Two (two) — Configured: environment (TWO_KEY).");
    expect(container.textContent).toContain(
      "Three (three) — The stored credential status could not be confirmed",
    );
    expect(container.textContent).toContain("Pi has not registered this provider.");
    expect(container.textContent).not.toContain("Four (four)");
    expect(container.textContent).toContain("Local (local)");
    expect(container.textContent).toContain("Definition in models.json");
    expect(sendProviderAction).toHaveBeenCalledWith({ type: "refresh" });

    const manage = container.querySelector<HTMLButtonElement>(
      '[aria-label="Manage Three (three)"]',
    );
    if (!manage) throw new Error("Missing Manage button");
    manage.focus();
    await act(async () => manage.click());
    const select = document.querySelector<HTMLSelectElement>("#provider-selection");
    if (!select) throw new Error("Missing provider selector");
    expect(select.value).toBe("three");
    expect(document.body.textContent).toContain(
      "Removing the stored auth.json credential does not revoke it remotely.",
    );
    const close = [...document.querySelectorAll("button")].find(
      (item) => item.textContent === "Close",
    );
    if (!close) throw new Error("Missing Close button");
    await act(async () => close.click());
    expect(document.activeElement).toBe(manage);

    state.flow = {
      id: "active",
      provider: "one",
      operation: "oauth",
      status: "working",
      notices: [],
    };
    await act(async () => manage.click());
    const activeSelect = document.querySelector<HTMLSelectElement>("#provider-selection");
    expect(activeSelect?.value).toBe("one");
    expect(unavailable(activeSelect)).toBe(true);
    expect(document.body.textContent).toContain("One: Sign in — In progress.");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  }
});

it("identifies remaining external authentication after signing out", async () => {
  const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const state: ProviderSetupState = {
    providers: [
      { id: "one", name: "One", status: { configured: true, source: "stored" }, methods: [] },
    ],
    flow: null,
  };
  vi.mocked(loadProviderSetup).mockImplementation(async () => structuredClone(state));
  vi.mocked(sendProviderAction).mockImplementation(async (action) => {
    if (action.type === "logout") {
      state.providers[0].status = { configured: true, source: "models_json_key" };
      state.flow = {
        id: "done",
        provider: "one",
        operation: "logout",
        status: "complete",
        notices: [],
      };
    }
    if (action.type === "acknowledge") state.flow = null;
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<ProviderSettings available desktopAvailable />));
    const manage = container.querySelector<HTMLButtonElement>('[aria-label="Manage One (one)"]');
    if (!manage) throw new Error("Missing Manage button");
    await act(async () => manage.click());
    const removeCredential = [...document.querySelectorAll("button")].find(
      (item) => item.textContent === "Remove stored credential",
    );
    if (!removeCredential) throw new Error("Missing credential removal button");
    await act(async () => removeCredential.click());
    const keep = document.activeElement as HTMLElement;
    expect(keep.textContent).toBe("Keep credential");
    expect(
      keep
        .getAttribute("aria-describedby")
        ?.split(" ")
        .map((id) => document.getElementById(id)?.textContent),
    ).toEqual([
      "Remove the stored credential for One (one)?",
      expect.stringContaining("does not revoke it remotely"),
    ]);
    await act(async () => {
      keep.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
    });
    expect(document.activeElement).toBe(removeCredential);
    expect(document.querySelector("#provider-selection")).not.toBeNull();
    await act(async () => removeCredential.click());
    const confirm = [...document.querySelectorAll("button")].find(
      (item) => item.textContent === "Confirm credential removal",
    );
    if (!confirm) throw new Error("Missing credential removal confirmation");
    confirm.focus();
    await act(async () => confirm.click());
    expect(document.activeElement?.id).toBe("provider-selection");
    expect(document.body.textContent).toContain("One: Credential removal — Complete.");
    expect(document.body.textContent).toContain(
      "After credential removal, Configured: models.json.",
    );
    expect(
      [...document.querySelectorAll("button")].some(
        (item) => item.textContent === "Remove stored credential",
      ),
    ).toBe(false);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    focused.mockRestore();
    vi.clearAllMocks();
  }
});

it("keeps refresh failures visible until a successful retry", async () => {
  vi.mocked(loadProviderSetup).mockResolvedValue({ providers: [], flow: null });
  vi.mocked(sendProviderAction)
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValue("complete");
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<ProviderSettings available desktopAvailable />));
    expect(container.textContent).toContain("Cannot refresh Pi provider configuration.");
    expect(toastForeground).toHaveBeenCalledExactlyOnceWith(
      "Cannot refresh Pi provider configuration.",
      "error",
    );
    expect(announceForeground).not.toHaveBeenCalledWith(
      "Cannot refresh Pi provider configuration.",
    );
    const retry = [...container.querySelectorAll("button")].find(
      (item) => item.textContent === "Refresh providers",
    );
    if (!retry) throw new Error("Missing retry button");
    await act(async () => retry.click());
    expect(container.textContent).not.toContain("Cannot refresh Pi provider configuration.");
    expect(container.textContent).toContain("No configured providers.");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  }
});

it.each(["settings", "manager"] as const)(
  "presents a persistent polling failure after an unfocused %s attempt",
  async (owner) => {
    vi.useFakeTimers();
    vi.mocked(sendProviderAction).mockResolvedValue("complete");
    vi.mocked(loadProviderSetup).mockRejectedValue(new Error("offline"));
    vi.mocked(toastForeground).mockReturnValueOnce(false).mockReturnValueOnce(true);
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () =>
        root.render(
          owner === "settings" ? (
            <ProviderSettings available desktopAvailable />
          ) : (
            <ProviderSetupDialog />
          ),
        ),
      );
      if (owner === "manager") {
        const trigger = container.querySelector("button");
        if (!trigger) throw new Error("Missing manager action");
        await act(async () => trigger.click());
      }
      expect(toastForeground).toHaveBeenCalledTimes(1);
      await act(async () => vi.advanceTimersByTimeAsync(1000));
      expect(toastForeground).toHaveBeenCalledTimes(2);
      await act(async () => vi.advanceTimersByTimeAsync(1000));
      expect(toastForeground).toHaveBeenCalledTimes(2);
    } finally {
      await act(async () => root.unmount());
      container.remove();
      vi.useRealTimers();
      vi.mocked(loadProviderSetup).mockReset();
      vi.clearAllMocks();
    }
  },
);

it("reports repeated provider polling failures once until recovery", async () => {
  vi.useFakeTimers();
  vi.mocked(sendProviderAction).mockResolvedValue("complete");
  vi.mocked(loadProviderSetup)
    .mockReset()
    .mockRejectedValueOnce(new Error("offline"))
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({ providers: [], flow: null })
    .mockRejectedValueOnce(new Error("offline"));
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<ProviderSettings available desktopAvailable />));
    expect(container.textContent).toContain("Cannot load providers. Retrying.");
    expect(toastForeground).toHaveBeenCalledExactlyOnceWith(
      "Cannot load providers. Retrying.",
      "error",
    );
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(toastForeground).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(container.textContent).not.toContain("Cannot load providers. Retrying.");
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(toastForeground).toHaveBeenCalledTimes(2);
    expect(announceForeground).not.toHaveBeenCalledWith("Cannot load providers. Retrying.");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.clearAllMocks();
  }
});

it("reports an explicitly requested refresh without announcing the initial load", async () => {
  vi.mocked(loadProviderSetup).mockResolvedValue({ providers: [], flow: null });
  let resolve!: (value: "complete") => void;
  const pending = new Promise<"complete">((done) => {
    resolve = done;
  });
  vi.mocked(sendProviderAction).mockResolvedValueOnce("complete").mockReturnValueOnce(pending);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<ProviderSettings available desktopAvailable />));
    expect(toastForeground).not.toHaveBeenCalled();
    const refresh = [...container.querySelectorAll("button")].find(
      (item) => item.textContent === "Refresh providers",
    );
    const add = [...container.querySelectorAll("button")].find(
      (item) => item.textContent === "Add provider",
    );
    if (!refresh || !add) throw new Error("Missing provider actions");
    refresh.focus();
    await act(async () => refresh.click());
    expect(document.activeElement).toBe(refresh);
    add.focus();
    await act(async () => resolve("complete"));
    expect(document.activeElement).toBe(add);
    expect(toastForeground).toHaveBeenCalledExactlyOnceWith("Providers refreshed.", "success");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  }
});

it("reports provider manager action failures with an error Toast", async () => {
  vi.mocked(loadProviderSetup).mockResolvedValue({ providers: [], flow: null });
  vi.mocked(sendProviderAction).mockRejectedValueOnce(new Error("offline"));
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<ProviderSetupDialog />));
    const trigger = container.querySelector("button");
    if (!trigger) throw new Error("Missing manager action");
    await act(async () => trigger.click());
    const message = "Cannot refresh Pi provider configuration. Try again.";
    expect(document.body.textContent).toContain(message);
    expect(toastForeground).toHaveBeenCalledExactlyOnceWith(message, "error");
    expect(announceForeground).not.toHaveBeenCalledWith(message);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  }
});

it("deduplicates provider manager load failure Toasts until recovery", async () => {
  vi.useFakeTimers();
  vi.mocked(sendProviderAction).mockResolvedValue("complete");
  vi.mocked(loadProviderSetup)
    .mockReset()
    .mockRejectedValueOnce(new Error("offline"))
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({ providers: [], flow: null })
    .mockRejectedValueOnce(new Error("offline"));
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<ProviderSetupDialog />));
    const trigger = container.querySelector("button");
    if (!trigger) throw new Error("Missing manager action");
    await act(async () => trigger.click());
    const message = "Cannot load provider setup. Retrying.";
    expect(document.body.textContent).toContain(message);
    expect(toastForeground).toHaveBeenCalledExactlyOnceWith(message, "error");
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(toastForeground).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(document.body.textContent).not.toContain(message);
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(toastForeground).toHaveBeenCalledTimes(2);
    expect(announceForeground).not.toHaveBeenCalledWith(message);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.mocked(loadProviderSetup).mockReset();
    vi.clearAllMocks();
  }
});

it("keeps the manager refresh action focused while it is pending", async () => {
  vi.mocked(loadProviderSetup).mockResolvedValue({ providers: [], flow: null });
  let resolve!: (value: "complete") => void;
  const pending = new Promise<"complete">((done) => {
    resolve = done;
  });
  vi.mocked(sendProviderAction).mockResolvedValueOnce("complete").mockReturnValueOnce(pending);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<ProviderSetupDialog />));
    const trigger = container.querySelector("button");
    if (!trigger) throw new Error("Missing manager action");
    await act(async () => trigger.click());
    const refresh = [...document.querySelectorAll("button")].find(
      (item) => item.textContent === "Refresh providers",
    );
    if (!refresh) throw new Error("Missing refresh action");
    refresh.focus();
    await act(async () => refresh.click());
    expect(document.activeElement).toBe(refresh);
    expect(refresh.getAttribute("aria-disabled")).toBe("true");
    await act(async () => resolve("complete"));
    expect(document.activeElement).toBe(refresh);
    expect(toastForeground).toHaveBeenCalledExactlyOnceWith("Providers refreshed.", "success");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  }
});

it("does not claim a queued refresh has completed during sign-in", async () => {
  const state: ProviderSetupState = {
    providers: [],
    flow: { id: "flow", provider: "one", operation: "oauth", status: "working", notices: [] },
  };
  vi.mocked(loadProviderSetup).mockImplementation(async () => structuredClone(state));
  let finish!: (value: "complete") => void;
  const pending = new Promise<"complete">((resolve) => (finish = resolve));
  vi.mocked(sendProviderAction).mockImplementation(async (action) => {
    if (action.type === "refresh") {
      if (action.waitForCompletion) return pending;
      return "queued";
    }
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<ProviderSettings available desktopAvailable />));
    const refresh = [...container.querySelectorAll("button")].find(
      (item) => item.textContent === "Refresh providers",
    );
    if (!refresh) throw new Error("Missing refresh action");
    await act(async () => refresh.click());
    expect(toastForeground).not.toHaveBeenCalledWith("Providers refreshed.", "success");
    expect(toastForeground).toHaveBeenCalledWith(
      "Provider refresh queued until the current operation finishes.",
      "info",
    );
    await act(async () => finish("complete"));
    expect(toastForeground).toHaveBeenCalledWith("Providers refreshed.", "success");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  }
});
