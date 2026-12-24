// @vitest-environment happy-dom
import { Toolbar } from "@base-ui/react/toolbar";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { unavailable } from "../../test-support/unavailable";
import { saveConnectionSettings } from "../../platform/connection/connection-settings";
import { announceForeground } from "../../feedback/foreground-announcement";
import { switchConnection } from "../../platform/connection/switch-connection";
import { setRemoteMode } from "../../platform/http";
import {
  installQuitDraftBridge,
  registerQuitDraft,
  UnsavedDraftError,
} from "../../platform/quit-draft";
import { ConnectionDialog } from "./connection-dialog";

vi.mock("../../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
vi.mock("../../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
vi.mock("../../platform/connection/switch-connection", () => ({
  switchConnection: vi.fn().mockResolvedValue(undefined),
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

afterEach(() => {
  localStorage.removeItem("goldfinch.desktop.connection");
  localStorage.removeItem("goldfinch.browser.connection");
  sessionStorage.removeItem("goldfinch.browser.target");
  delete window.__TAURI__;
  window.history.replaceState(null, "", "/");
  setRemoteMode(false);
  vi.clearAllMocks();
});

function button(name: string) {
  const found = [...document.querySelectorAll("button")].find((item) => item.textContent === name);
  if (!found) throw new Error(`Missing button ${name}`);
  return found;
}

async function click(name: string) {
  await act(async () => button(name).click());
}

async function escape() {
  await act(async () =>
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    ),
  );
}

async function change(id: string, value: string) {
  const input = document.querySelector<HTMLInputElement | HTMLSelectElement>(`#${id}`);
  if (!input) throw new Error(`Missing field ${id}`);
  await act(async () => {
    const prototype =
      input instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Reflect.set(prototype, "value", value, input);
    input.dispatchEvent(
      new Event(input instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }),
    );
  });
}

async function render() {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <Toolbar.Root>
        <ConnectionDialog />
      </Toolbar.Root>,
    ),
  );
  return async () => {
    await act(async () => root.unmount());
    container.remove();
  };
}

function desktop() {
  const invoke = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(window, "__TAURI__", {
    configurable: true,
    value: { core: { invoke } },
  });
  return invoke;
}

it("opens Connections by shortcut and restores the invoking focus", async () => {
  const dispose = await render();
  const origin = document.createElement("button");
  document.body.append(origin);
  const press = async (options: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent("keydown", {
      key: "O",
      altKey: true,
      shiftKey: true,
      bubbles: true,
      cancelable: true,
      ...options,
    });
    await act(async () => origin.dispatchEvent(event));
    return event;
  };
  try {
    expect(button("Connections").getAttribute("aria-keyshortcuts")).toBe("Alt+Shift+O");
    origin.focus();
    expect((await press({ isComposing: true })).defaultPrevented).toBe(false);
    expect((await press({ keyCode: 229 })).defaultPrevented).toBe(false);
    expect((await press({ repeat: true })).defaultPrevented).toBe(true);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    const menu = document.createElement("div");
    menu.setAttribute("role", "menu");
    document.body.append(menu);
    expect((await press()).defaultPrevented).toBe(false);
    menu.remove();
    expect((await press()).defaultPrevented).toBe(true);
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog?.contains(document.activeElement)).toBe(true);
    expect((await press()).defaultPrevented).toBe(false);
    await act(async () =>
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      ),
    );
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(origin);
  } finally {
    origin.remove();
    await dispose();
  }
});

it("adds and switches to a named desktop connection without changing Local first", async () => {
  desktop();
  const dispose = await render();
  try {
    await click("Connections");
    expect(document.body.textContent).toContain("Current connection: Local.");
    await click("Add connection");
    await change("connection-name", "Home");
    await change("connection-address", "https://home.example/");
    await click("Save connection");
    expect(JSON.parse(localStorage.getItem("goldfinch.desktop.connection")!)).toEqual({
      mode: "local",
      connections: [{ name: "Home", endpoint: "https://home.example" }],
    });
    await click("Switch");
    await vi.waitFor(() =>
      expect(switchConnection).toHaveBeenCalledWith(
        "desktop",
        { mode: "local" },
        expect.objectContaining({ target: { mode: "local" } }),
        { mode: "remote", endpoint: "https://home.example" },
      ),
    );
  } finally {
    await dispose();
  }
});

it("warns about unsaved drafts and attachments and permits canceling the switch", async () => {
  desktop();
  saveConnectionSettings("desktop", {
    target: { mode: "local" },
    connections: [{ name: "Home", endpoint: "https://home.example" }],
  });
  const failure = new UnsavedDraftError(new Error("Disk unavailable"), {
    cwd: "project",
    sessionFile: "session",
    count: 1,
  });
  const unregister = registerQuitDraft({
    prepare: async () => {
      throw failure;
    },
    settle: async () => {},
    switch: async () => {
      throw failure;
    },
  });
  const dispose = await render();
  try {
    await click("Connections");
    await change("connection-selection", "https://home.example");
    await click("Switch");
    expect(document.body.textContent).toContain("Draft not saved: Disk unavailable");
    expect(document.body.textContent).toContain("1 unsent attachment in session.");
    expect(document.activeElement).toBe(button("Cancel"));
    const described = button("Cancel")
      .getAttribute("aria-describedby")
      ?.split(" ")
      .map((id) => document.getElementById(id)?.textContent)
      .join(" ");
    expect(described).toContain("Switch backend?");
    expect(described).toContain("Draft not saved: Disk unavailable");
    expect(described).toContain("1 unsent attachment in session.");
    await escape();
    expect(document.body.textContent).not.toContain("Switch backend?");
    expect(document.activeElement).toBe(document.querySelector("#connection-selection"));
    await click("Switch");
    await click("Cancel");
    expect(switchConnection).not.toHaveBeenCalled();
    await click("Switch");
    await click("Discard unsaved drafts and switch");
    await vi.waitFor(() => expect(switchConnection).toHaveBeenCalledOnce());
  } finally {
    await dispose();
    unregister();
  }
});

it("validates the name and keeps an invalid address editable", async () => {
  desktop();
  const dispose = await render();
  try {
    await click("Connections");
    await click("Add connection");
    await click("Save connection");
    expect(document.activeElement).toBe(document.querySelector("#connection-name"));
    expect(document.querySelector("#connection-name")?.getAttribute("aria-invalid")).toBe("true");
    await change("connection-name", "Work");
    await change("connection-address", "invalid");
    await click("Save connection");
    expect(document.activeElement).toBe(document.querySelector("#connection-address"));
    expect(document.querySelector("#connection-address")?.getAttribute("aria-invalid")).toBe(
      "true",
    );
    expect(localStorage.getItem("goldfinch.desktop.connection")).toBeNull();
  } finally {
    await dispose();
  }
});

it("associates a duplicate backend address with its field", async () => {
  desktop();
  saveConnectionSettings("desktop", {
    target: { mode: "local" },
    connections: [{ name: "Home", endpoint: "https://home.example" }],
  });
  const dispose = await render();
  try {
    await click("Connections");
    await click("Add connection");
    await change("connection-name", "Duplicate");
    await change("connection-address", "https://home.example/");
    await click("Save connection");
    const address = document.querySelector<HTMLInputElement>("#connection-address")!;
    expect(document.activeElement).toBe(address);
    expect(address.getAttribute("aria-invalid")).toBe("true");
    expect(address.getAttribute("aria-describedby")).toBe(
      "connection-address-description connection-error",
    );
    expect(document.querySelector("#connection-error")?.textContent).toContain("must be unique");
    expect(document.querySelector<HTMLInputElement>("#connection-name")?.value).toBe("Duplicate");
    expect(address.value).toBe("https://home.example/");
  } finally {
    await dispose();
  }
});

it("edits and removes a saved connection without changing the active backend", async () => {
  desktop();
  saveConnectionSettings("desktop", {
    target: { mode: "local" },
    connections: [{ name: "Home", endpoint: "https://home.example" }],
  });
  const dispose = await render();
  try {
    await click("Connections");
    await change("connection-selection", "https://home.example");
    await click("Edit connection");
    await change("connection-name", "Home server");
    await click("Save connection");
    expect(localStorage.getItem("goldfinch.desktop.connection")).toContain("Home server");
    await click("Remove connection");
    expect(document.body.textContent).toContain("Home server will be removed");
    await click("Keep connection");
    expect(document.activeElement).toBe(button("Remove connection"));
    await click("Remove connection");
    await click("Remove connection");
    expect(JSON.parse(localStorage.getItem("goldfinch.desktop.connection")!)).toEqual({
      mode: "local",
    });
    expect(document.body.textContent).toContain("Current connection: Local.");
  } finally {
    await dispose();
  }
});

it("protects an unfinished connection edit on Quit or dialog close", async () => {
  desktop();
  const dispose = await render();
  const reply = vi.fn().mockResolvedValue(undefined);
  const uninstallBridge = installQuitDraftBridge(reply);
  try {
    await click("Connections");
    await click("Add connection");
    await change("connection-name", "Unfinished");
    await act(async () =>
      window.dispatchEvent(new CustomEvent("goldfinch:prepare-quit", { detail: "quit" })),
    );
    await vi.waitFor(() =>
      expect(reply).toHaveBeenCalledWith(
        "quit",
        "Save or discard the connection changes before quitting or switching.",
        [],
      ),
    );
    await act(async () =>
      window.dispatchEvent(new CustomEvent("goldfinch:release-quit", { detail: "quit" })),
    );
    await click("Close");
    expect(document.activeElement).toBe(button("Keep editing"));
    await escape();
    expect((document.querySelector("#connection-name") as HTMLInputElement).value).toBe(
      "Unfinished",
    );
    await click("Close");
    await click("Keep editing");
    expect((document.querySelector("#connection-name") as HTMLInputElement).value).toBe(
      "Unfinished",
    );
    await click("Close");
    await click("Discard changes");
    expect(localStorage.getItem("goldfinch.desktop.connection")).toBeNull();
  } finally {
    uninstallBridge();
    await dispose();
  }
});

it("asks before Cancel editing discards, and returns to the connection list", async () => {
  desktop();
  const dispose = await render();
  try {
    await click("Connections");
    await click("Add connection");
    await change("connection-name", "Unfinished");
    await click("Cancel editing");
    await click("Keep editing");
    expect((document.querySelector("#connection-name") as HTMLInputElement).value).toBe(
      "Unfinished",
    );
    expect(document.activeElement).toBe(button("Cancel editing"));
    await act(async () => document.getElementById("connection-address")?.focus());
    await escape();
    await click("Keep editing");
    expect(document.activeElement).toBe(document.getElementById("connection-address"));
    await click("Cancel editing");
    await click("Discard changes");
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    expect(document.querySelector("#connection-name")).toBeNull();
    expect(document.activeElement).toBe(document.querySelector("#connection-selection"));
  } finally {
    await dispose();
  }
});

it("closes an unchanged connection edit without asking to discard", async () => {
  desktop();
  saveConnectionSettings("desktop", {
    target: { mode: "local" },
    connections: [{ name: "Home", endpoint: "https://home.example" }],
  });
  const dispose = await render();
  try {
    await click("Connections");
    await change("connection-selection", "https://home.example");
    await click("Edit connection");
    await click("Close");
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await click("Connections");
    expect(document.querySelector("#connection-name")).toBeNull();
  } finally {
    await dispose();
  }
});

it("offers the browser's original server without a backend connection", async () => {
  const dispose = await render();
  try {
    await click("Connections");
    expect(document.body.textContent).toContain("Current connection: This server.");
    expect(document.querySelector("#connection-selection")?.textContent).toContain("This server");
    expect(unavailable(button("Add connection"))).toBe(false);
  } finally {
    await dispose();
  }
});

it("shows this tab's active backend when another tab changes the saved target", async () => {
  setRemoteMode(true, "https://first.example");
  saveConnectionSettings("browser", {
    target: { mode: "remote", endpoint: "https://second.example" },
    connections: [
      { name: "First", endpoint: "https://first.example" },
      { name: "Second", endpoint: "https://second.example" },
    ],
  });
  const dispose = await render();
  try {
    await click("Connections");
    expect(document.body.textContent).toContain("Current connection: First.");
    expect((document.querySelector("#connection-selection") as HTMLSelectElement).value).toBe(
      "https://first.example",
    );
    await change("connection-selection", "https://second.example");
    expect(unavailable(button("Switch"))).toBe(false);
    await change("connection-selection", "https://first.example");
    await click("Edit connection");
    await change("connection-name", "First renamed");
    await click("Save connection");
    expect(JSON.parse(localStorage.getItem("goldfinch.browser.connection")!).endpoint).toBe(
      "https://second.example",
    );
    expect(document.body.textContent).toContain("Current connection: First renamed.");
  } finally {
    await dispose();
  }
});

it("allows reconnecting after invalid browser connection settings are reset", async () => {
  localStorage.setItem("goldfinch.browser.connection", "{");
  const dispose = await render();
  try {
    await click("Connections");
    const heading = document.querySelector<HTMLElement>('[data-slot="dialog-title"]');
    const loadError = document.getElementById("connection-error");
    if (!heading || !loadError?.textContent) throw new Error("Missing connection load error");
    await vi.waitFor(() => expect(document.activeElement).toBe(heading));
    const errorIds = heading.getAttribute("aria-describedby")?.split(" ") ?? [];
    expect(errorIds.map((id) => document.getElementById(id)?.textContent).join(" ")).toContain(
      loadError.textContent,
    );
    expect(document.body.textContent).not.toContain("Saved connections reset.");
    button("Reset saved connections").focus();
    await click("Reset saved connections");
    expect(document.body.textContent).toContain("Reconnect to apply them.");
    expect(document.activeElement).toBe(document.getElementById("connection-selection"));
    await click("Close");
    await click("Connections");
    await click("Reconnect");
    await vi.waitFor(() =>
      expect(switchConnection).toHaveBeenCalledWith(
        "browser",
        { mode: "remote", endpoint: window.location.origin },
        expect.any(Object),
        { mode: "remote", endpoint: window.location.origin },
      ),
    );
  } finally {
    await dispose();
  }
});

it("offers desktop sign-in for the selected remote backend", async () => {
  const invoke = desktop();
  setRemoteMode(true);
  window.history.replaceState(null, "", "/?backend=https%3A%2F%2Fhome.example&mode=remote");
  saveConnectionSettings("desktop", {
    target: { mode: "remote", endpoint: "https://home.example" },
    connections: [{ name: "Home", endpoint: "https://home.example" }],
  });
  const dispose = await render();
  try {
    await click("Connections");
    await click("Sign in to current backend");
    await vi.waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("plugin:desktop|open_proxy_sign_in"),
    );
    expect(announceForeground).toHaveBeenCalledWith(
      expect.stringContaining("Sign in in the new window"),
    );
  } finally {
    await dispose();
  }
});
