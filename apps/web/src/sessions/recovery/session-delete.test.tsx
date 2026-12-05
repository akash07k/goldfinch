// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vite-plus/test";
import type { SessionDiscovery } from "contracts";
import { toastForeground } from "../../feedback/foreground-toast";
import { SessionTree } from "../navigation/tree/session-tree";

vi.mock("../../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, options: RequestInit) => {
      if (typeof options.body !== "string") throw new Error("Missing request body");
      const request = JSON.parse(options.body) as { action: string };
      return new Response(
        JSON.stringify(
          request.action === "prepare"
            ? { token: "prepared" }
            : request.action === "status"
              ? { status: "ready" }
              : { ok: true },
        ),
      );
    }),
  );
  window.__TAURI__ = { core: { invoke: vi.fn().mockResolvedValue(undefined) } };
});

const session = {
  id: "one",
  path: "C:\\sessions\\one.jsonl",
  cwd: "C:\\project",
  name: "Original",
  firstMessage: "hello",
  modified: "2026-01-01T00:00:00.000Z",
  messageCount: 1,
};
const discovery: SessionDiscovery = {
  type: "session-discovery",
  directories: [
    {
      cwd: session.cwd,
      sessions: [session],
      today: [],
      yesterday: [],
      last7Days: [],
      last15Days: [],
      last30Days: [],
    },
  ],
  errors: [],
};

async function setup(snapshot: SessionDiscovery = discovery) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const open = vi.fn();
  await act(async () =>
    root.render(<SessionTree discovery={snapshot} canOpen canManage onOpen={open} />),
  );
  const item = document.getElementById(`session-${encodeURIComponent(session.path)}`);
  if (!item) throw new Error("Missing session");
  return {
    item,
    open,
    cleanup: async () => {
      await act(async () => root.unmount());
      container.remove();
      delete window.__TAURI__;
      vi.unstubAllGlobals();
      vi.clearAllMocks();
    },
    render: async (next: SessionDiscovery, canManage = true) => {
      await act(async () =>
        root.render(
          <SessionTree discovery={next} canOpen canManage={canManage} onOpen={vi.fn()} />,
        ),
      );
    },
  };
}

function dialog() {
  const element = document.querySelector<HTMLElement>("[role=dialog]");
  if (!element) throw new Error("Missing deletion dialog");
  return element;
}

function button(container: ParentNode, text: string) {
  const element = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (candidate) => candidate.textContent === text,
  );
  if (!element) throw new Error(`Missing button: ${text}`);
  return element;
}

async function submit() {
  const form = dialog().querySelector("form");
  if (!form) throw new Error("Missing deletion form");
  await act(async () =>
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
}

it("defaults to recycling, blocks duplicate submissions and reports the native result", async () => {
  let resolve!: (result: { outcome: string }) => void;
  const invoke = vi.fn().mockImplementation((command: string) =>
    command.endsWith("recycle_session")
      ? new Promise<{ outcome: string }>((done) => {
          resolve = done;
        })
      : Promise.resolve(),
  );
  window.__TAURI__ = { core: { invoke } };
  const { item, open, cleanup } = await setup();
  try {
    await act(async () => {
      item.focus();
      item.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true }));
    });
    expect(dialog().textContent).toContain("Original");
    const recycle = dialog().querySelector<HTMLInputElement>("#session-recycle");
    expect(recycle?.checked).toBe(true);
    expect(document.activeElement).toBe(button(dialog(), "Cancel"));
    await submit();
    await submit();
    expect(
      invoke.mock.calls.filter(([command]) => command.endsWith("recycle_session")),
    ).toHaveLength(1);
    expect(button(dialog(), "Cancel").disabled).toBe(true);
    expect(open).not.toHaveBeenCalled();
    expect(invoke).toHaveBeenCalledWith("plugin:desktop|recycle_session", {
      cwd: session.cwd,
      sessionFile: session.path,
      sessionId: session.id,
      token: "prepared",
      decisionId: expect.any(String),
    });
    await act(async () => resolve({ outcome: "permanently-deleted" }));
    expect(document.querySelector("[role=dialog]")).toBeNull();
    expect(toastForeground).toHaveBeenCalledWith("Session permanently deleted.", "success");
  } finally {
    await cleanup();
  }
});

it("cancels without deleting and requires fresh confirmation after a native error", async () => {
  const invoke = vi
    .fn()
    .mockImplementation((command: string) =>
      command.endsWith("recycle_session")
        ? Promise.reject("Restart before deleting this session.")
        : Promise.resolve(),
    );
  window.__TAURI__ = { core: { invoke } };
  const { item, open, cleanup } = await setup();
  try {
    await act(async () => {
      item.focus();
      item.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true }));
    });

    await act(async () => button(dialog(), "Cancel").click());
    expect(invoke.mock.calls.some(([command]) => command.endsWith("recycle_session"))).toBe(false);
    expect(document.activeElement).toBe(item);
    const deleteAction = item.querySelector<HTMLButtonElement>('[aria-label="Delete session"]');
    if (!deleteAction) throw new Error("Missing delete action");
    await act(async () => deleteAction.click());
    expect(open).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(button(dialog(), "Cancel"));
    await act(async () => button(dialog(), "Cancel").click());
    expect(document.activeElement).toBe(item);
    await act(async () => {
      item.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true }));
    });
    button(dialog(), "Delete session").focus();
    await submit();
    expect(dialog().textContent).toContain("Restart before deleting this session.");
    expect(button(dialog(), "Delete session").disabled).toBe(true);
    expect(document.activeElement).toBe(button(dialog(), "Cancel"));
  } finally {
    await cleanup();
  }
});

it("offers context-menu actions without shortcut instructions in the item name", async () => {
  const { item, open, cleanup } = await setup();
  try {
    const labelledBy = item.getAttribute("aria-labelledby")?.split(" ") ?? [];
    const label = labelledBy.map((id) => document.getElementById(id)?.textContent).join(" ");
    expect(label).toContain("Original");
    expect(label).not.toContain("Press");
    expect(item.hasAttribute("aria-haspopup")).toBe(false);
    const context = new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      button: 2,
      clientX: 20,
      clientY: 20,
    });
    await act(async () => {
      [...document.querySelectorAll("button")]
        .find((button) => button.textContent === "Search")
        ?.click();
    });
    await act(async () => {
      document.querySelector<HTMLInputElement>("input[type=search]")?.focus();
      item.dispatchEvent(context);
    });
    expect(context.defaultPrevented).toBe(true);
    const menu = document.querySelector<HTMLElement>('[role="menu"]');
    if (!menu) throw new Error("Missing session context menu");
    expect(menu.textContent).toContain("Rename session");
    const deleteAction = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (candidate) => candidate.textContent?.startsWith("Delete session"),
    );
    if (!deleteAction) throw new Error("Missing context-menu delete action");
    expect(deleteAction.textContent).toContain("Delete");
    await act(async () =>
      deleteAction.dispatchEvent(
        new KeyboardEvent("keydown", { key: "d", bubbles: true, cancelable: true }),
      ),
    );
    expect(dialog().textContent).toContain("Original");
    expect(document.activeElement).toBe(button(dialog(), "Cancel"));
    await act(async () => button(dialog(), "Cancel").click());
    expect(document.activeElement).toBe(item);
    expect(open).not.toHaveBeenCalled();
  } finally {
    await cleanup();
  }
});

it("opens rename from the context menu and returns focus to the tree", async () => {
  const { item, cleanup } = await setup();
  try {
    await act(async () => {
      item.focus();
      item.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    });
    const menu = document.querySelector<HTMLElement>('[role="menu"]');
    if (!menu) throw new Error("Missing session context menu");
    const rename = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((candidate) =>
      candidate.textContent?.startsWith("Rename session"),
    );
    if (!rename) throw new Error("Missing context-menu rename action");
    expect(rename.textContent).toContain("F2");
    await act(async () =>
      rename.dispatchEvent(
        new KeyboardEvent("keydown", { key: "r", bubbles: true, cancelable: true }),
      ),
    );
    expect(document.querySelector<HTMLInputElement>("#session-name")).not.toBeNull();
    await act(async () => button(dialog(), "Cancel").click());
    await act(async () =>
      item.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })),
    );
    const reopened = document.querySelector<HTMLElement>('[role="menu"]');
    const reopenedRename = [...reopened!.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (candidate) => candidate.textContent?.startsWith("Rename session"),
    );
    if (!reopenedRename) throw new Error("Missing context-menu rename action");
    await act(async () => {
      reopenedRename.focus();
      reopenedRename.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      reopenedRename.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true }));
    });
    const input = document.querySelector<HTMLInputElement>("#session-name");
    if (!input) throw new Error("Missing rename dialog");
    expect(document.activeElement).toBe(input);
    await act(async () => button(dialog(), "Cancel").click());
    expect(document.activeElement).toBe(item);
  } finally {
    await cleanup();
  }
});

it("requires a separate permanent choice and sends the session identity", async () => {
  const fetch = vi.mocked(globalThis.fetch);
  const { item, cleanup } = await setup();
  try {
    await act(async () => {
      item.focus();
      item.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true }));
    });
    const permanent = dialog().querySelector<HTMLInputElement>("#session-permanent");
    if (!permanent) throw new Error("Missing permanent deletion option");
    await act(async () => permanent.click());
    await submit();
    expect(fetch).toHaveBeenCalledWith(
      "/api/conversation/deletion",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          action: "delete-permanently",
          cwd: session.cwd,
          sessionFile: session.path,
          sessionId: session.id,
          token: "prepared",
        }),
      }),
    );
    expect(toastForeground).toHaveBeenCalledWith("Session permanently deleted.", "success");
  } finally {
    await cleanup();
  }
});

