// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vite-plus/test";
import { unavailable } from "../../test-support/unavailable";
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
            ? { token: "prepared", unsaved: false }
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
    expect(document.activeElement).toBe(dialog().querySelector("[data-slot=dialog-title]"));
    const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    await act(async () => recycle?.dispatchEvent(enter));
    // Preventing the default is what stops the browser's implicit form submission.
    expect(enter.defaultPrevented).toBe(true);
    await submit();
    await submit();
    expect(
      invoke.mock.calls.filter(([command]) => command.endsWith("recycle_session")),
    ).toHaveLength(1);
    expect(unavailable(button(dialog(), "Cancel"))).toBe(true);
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

    expect(document.activeElement).toBe(dialog().querySelector("[data-slot=dialog-title]"));
    await act(async () => button(dialog(), "Cancel").click());
    expect(invoke.mock.calls.some(([command]) => command.endsWith("recycle_session"))).toBe(false);
    expect(document.activeElement).toBe(item);
    expect(open).not.toHaveBeenCalled();
    await act(async () => {
      item.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true }));
    });
    button(dialog(), "Delete session").focus();
    await submit();
    expect(dialog().textContent).toContain("Restart before deleting this session.");
    expect(unavailable(button(dialog(), "Delete session"))).toBe(true);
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
    expect(item.getAttribute("aria-haspopup")).toBe("menu");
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
    expect(document.activeElement).toBe(dialog().querySelector("[data-slot=dialog-title]"));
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
    expect(rename.textContent).toBe("Rename session... (R)");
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

it("keeps a pending deletion error visible when discovery disconnects", async () => {
  let reject!: (error: string) => void;
  const invoke = vi.fn().mockImplementation((command: string) =>
    command.endsWith("recycle_session")
      ? new Promise<string>((_, fail) => {
          reject = fail;
        })
      : Promise.resolve(),
  );
  window.__TAURI__ = { core: { invoke } };
  const { item, render, cleanup } = await setup();
  try {
    await act(async () => {
      item.focus();
      item.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true }));
    });
    await submit();
    await render({ type: "session-discovery-error", message: "Discovery failed." }, false);
    await act(async () => reject("Deletion failed while disconnected."));
    expect(dialog().textContent).toContain("Deletion failed while disconnected.");
    expect(unavailable(button(dialog(), "Delete session"))).toBe(true);
    expect(unavailable(button(dialog(), "Cancel"))).toBe(false);
  } finally {
    await cleanup();
  }
});

it("reports a canceled Windows warning without claiming deletion", async () => {
  const invoke = vi
    .fn()
    .mockImplementation((command: string) =>
      Promise.resolve(
        command.endsWith("recycle_session") ? { outcome: "canceled-or-aborted" } : undefined,
      ),
    );
  window.__TAURI__ = { core: { invoke } };
  const { item, cleanup } = await setup();
  try {
    await act(async () => {
      item.focus();
      item.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true }));
    });
    await submit();
    expect(toastForeground).toHaveBeenCalledWith(
      expect.stringContaining("Session deletion canceled or aborted."),
      "info",
    );
    expect(toastForeground).not.toHaveBeenCalledWith(expect.stringContaining("deleted"), "success");
  } finally {
    await cleanup();
  }
});

it("reports a recycled session and scopes Delete to session tree items", async () => {
  const invoke = vi
    .fn()
    .mockImplementation((command: string) =>
      Promise.resolve(command.endsWith("recycle_session") ? { outcome: "recycled" } : undefined),
    );
  window.__TAURI__ = { core: { invoke } };
  const { item, cleanup } = await setup();
  try {
    await act(async () => {
      [...document.querySelectorAll("button")]
        .find((button) => button.textContent === "Search")
        ?.click();
    });
    const search = document.querySelector<HTMLInputElement>("#search-sessions");
    if (!search) throw new Error("Missing session search");
    await act(async () => {
      search.focus();
      search.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true }));
    });
    expect(document.querySelector("[role=dialog]")).toBeNull();
    await act(async () => {
      item.focus();
      item.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true }));
    });
    await submit();
    expect(toastForeground).toHaveBeenCalledWith("Session moved to the Recycle Bin.", "success");
  } finally {
    await cleanup();
  }
});

it.each([false, true])("dismisses shutdown safely: %s", async (pending) => {
  const checking = "Checking session shutdown. You can dismiss without deleting.";
  const shutdown = "Session shutdown is pending. You can dismiss without deleting.";
  const invoke = vi.fn().mockResolvedValue(undefined);
  window.__TAURI__ = { core: { invoke } };
  const notify = vi.fn();
  const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  Object.defineProperty(document, "ariaNotify", { configurable: true, value: notify });
  let resolveFirstStatus!: (response: Response) => void;
  const firstStatus = new Promise<Response>((resolve) => {
    resolveFirstStatus = resolve;
  });
  let resolveStatus!: (response: Response) => void;
  const status = new Promise<Response>((resolve) => {
    resolveStatus = resolve;
  });
  let statusRequests = 0;
  const fetch = vi.mocked(globalThis.fetch);
  fetch.mockImplementation(async (_url, options) => {
    if (typeof options?.body !== "string") throw new Error("Missing request body");
    const request = JSON.parse(options.body) as { action: string };
    if (request.action === "status") {
      if (statusRequests++ === 0) return firstStatus;
      return status;
    }
    return new Response(
      JSON.stringify(
        request.action === "prepare" ? { token: "prepared", unsaved: false } : { ok: true },
      ),
    );
  });
  const { item, cleanup } = await setup();
  try {
    await act(async () => {
      item.focus();
      item.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true }));
    });
    button(dialog(), "Delete session").focus();
    await submit();
    expect(dialog().textContent).toContain(checking);
    expect(document.activeElement).toBe(button(dialog(), "Dismiss"));
    expect(notify).toHaveBeenLastCalledWith(checking);
    if (pending) {
      await act(async () => {
        resolveFirstStatus(new Response(JSON.stringify({ status: "pending" })));
      });
      expect(dialog().textContent).toContain(shutdown);
      expect(document.activeElement).toBe(button(dialog(), "Dismiss"));
      expect(notify).toHaveBeenCalledWith(shutdown);
      await vi.waitFor(() => expect(statusRequests).toBe(2));
      expect(notify).toHaveBeenCalledTimes(3);
    }
    expect(dialog().querySelector('[role="status"]')).toBeNull();
    await act(async () => button(dialog(), "Dismiss").click());
    expect(document.querySelector("[role=dialog]")).toBeNull();
    expect(document.activeElement).toBe(item);
    await act(async () => {
      resolveFirstStatus(new Response(JSON.stringify({ status: "ready" })));
      resolveStatus(new Response(JSON.stringify({ status: "ready" })));
      await Promise.all([firstStatus, status]);
    });
    const actions = fetch.mock.calls.map(([, options]) =>
      typeof options?.body === "string" ? JSON.parse(options.body).action : "",
    );
    expect(actions).toContain("dismiss");
    expect(actions).not.toContain("delete-permanently");
    expect(invoke).not.toHaveBeenCalledWith("plugin:desktop|recycle_session", expect.anything());
  } finally {
    resolveFirstStatus(new Response(JSON.stringify({ status: "pending" })));
    resolveStatus(new Response(JSON.stringify({ status: "ready" })));
    await cleanup();
    Reflect.deleteProperty(document, "ariaNotify");
    hasFocus.mockRestore();
  }
});

it("releases a decision acquired after the user cancels", async () => {
  let resolveBegin!: () => void;
  const invoke = vi.fn().mockImplementation((command: string) =>
    command.endsWith("begin_deletion_decision")
      ? new Promise<void>((resolve) => {
          resolveBegin = resolve;
        })
      : Promise.resolve(),
  );
  window.__TAURI__ = { core: { invoke } };
  const { item, cleanup } = await setup();
  try {
    await act(async () => {
      item.focus();
      item.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true }));
    });
    await act(async () => button(dialog(), "Cancel").click());
    expect(dialog().textContent).toContain("Dismissing session deletion");
    await act(async () => resolveBegin());
    expect(document.querySelector("[role=dialog]")).toBeNull();
    expect(
      invoke.mock.calls.filter(([command]) => command.endsWith("end_deletion_decision")),
    ).toHaveLength(1);
    expect(invoke.mock.calls.some(([command]) => command.endsWith("recycle_session"))).toBe(false);
  } finally {
    resolveBegin();
    await cleanup();
  }
});

it("reports an uncertain preparation without attempting deletion", async () => {
  const invoke = vi.fn().mockResolvedValue(undefined);
  window.__TAURI__ = { core: { invoke } };
  const fetch = vi.mocked(globalThis.fetch);
  fetch.mockRejectedValueOnce(new Error("Connection lost"));
  const { item, cleanup } = await setup();
  try {
    await act(async () => {
      item.focus();
      item.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true }));
    });
    await submit();
    expect(dialog().textContent).toContain(
      "The session may have stopped and a deletion guard may remain until restart.",
    );
    expect(document.activeElement).toBe(button(dialog(), "Cancel"));
    expect(unavailable(button(dialog(), "Delete session"))).toBe(true);
    expect(invoke).not.toHaveBeenCalledWith("plugin:desktop|recycle_session", expect.anything());
  } finally {
    await cleanup();
  }
});

it("focuses the next distinct visible session after deletion", async () => {
  const invoke = vi
    .fn()
    .mockImplementation((command: string) =>
      Promise.resolve(command.endsWith("recycle_session") ? { outcome: "recycled" } : undefined),
    );
  window.__TAURI__ = { core: { invoke } };
  const other = { ...session, id: "two", path: "C:\\sessions\\two.jsonl", name: "Other" };
  const snapshot: SessionDiscovery = {
    ...discovery,
    directories: [
      {
        ...discovery.directories[0]!,
        sessions: [session, other],
        today: [session.path, other.path],
      },
    ],
  };
  const { open, cleanup } = await setup(snapshot);
  try {
    const origin = document.getElementById(`today-session-${encodeURIComponent(session.path)}`);
    const next = document.getElementById(`today-session-${encodeURIComponent(other.path)}`);
    if (!origin || !next) throw new Error("Missing grouped session items");
    await act(async () => {
      origin.focus();
      origin.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true }));
    });
    await submit();
    expect(document.activeElement).toBe(next);
    expect(open).not.toHaveBeenCalled();
  } finally {
    await cleanup();
  }
});

it("focuses the previous visible session when there is no next one", async () => {
  const invoke = vi
    .fn()
    .mockImplementation((command: string) =>
      Promise.resolve(command.endsWith("recycle_session") ? { outcome: "recycled" } : undefined),
    );
  window.__TAURI__ = { core: { invoke } };
  const other = { ...session, id: "two", path: "C:\\sessions\\two.jsonl", name: "Other" };
  const snapshot: SessionDiscovery = {
    ...discovery,
    directories: [{ ...discovery.directories[0]!, sessions: [other, session] }],
  };
  const { item, open, cleanup } = await setup(snapshot);
  try {
    const previous = document.getElementById(`session-${encodeURIComponent(other.path)}`);
    if (!previous) throw new Error("Missing previous session");
    await act(async () => {
      item.focus();
      item.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true }));
    });
    await submit();
    expect(document.activeElement).toBe(previous);
    expect(open).not.toHaveBeenCalled();
  } finally {
    await cleanup();
  }
});

it.each([true, false])(
  "focuses an available recovery control when no other session remains (connected: %s)",
  async (connected) => {
    const invoke = vi
      .fn()
      .mockImplementation((command: string) =>
        Promise.resolve(command.endsWith("recycle_session") ? { outcome: "recycled" } : undefined),
      );
    window.__TAURI__ = { core: { invoke } };
    const create = document.createElement("button");
    create.id = "new-session";
    create.setAttribute("aria-disabled", String(!connected));
    document.body.append(create);
    const recovery = document.createElement("p");
    recovery.id = "session-connection-recovery";
    recovery.tabIndex = -1;
    document.body.append(recovery);
    const { item, open, cleanup } = await setup();
    try {
      await act(async () => {
        item.focus();
        item.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true }));
      });
      await submit();
      expect(document.activeElement).toBe(connected ? create : recovery);
      expect(open).not.toHaveBeenCalled();
    } finally {
      await cleanup();
      create.remove();
      recovery.remove();
    }
  },
);
