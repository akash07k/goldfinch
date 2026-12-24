// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { unavailable } from "../test-support/unavailable";
import { NotificationArea } from "./notification-area";
import { notificationDelivery, publishNotificationEvent } from "./notification-client";
import { setRemoteMode } from "../platform/http";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("reconciles live requests and shared clearing without moving focus on updates", async () => {
  let pending = [
    {
      id: "request",
      sessionId: "session",
      title: "Choose an option",
      method: "select",
      cwd: "C:\\project",
    },
  ];
  let entries = [
    {
      id: "history",
      source: "backend",
      kind: "input",
      message: "Input requested",
      sessionId: "session",
      createdAt: "2026-01-01T00:00:00.000Z",
    },
  ];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        entries = [];
        return Response.json({ ok: true });
      }
      if (url.endsWith("/pending")) return Response.json(pending);
      if (url.endsWith("/status")) return Response.json({ writeFailures: 0 });
      return Response.json({ entries });
    }),
  );
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<NotificationArea connection="connected" />));
    const trigger = container.querySelector("button")!;
    expect(trigger.textContent).toContain("1 pending");
    trigger.focus();
    await act(async () => trigger.click());
    const heading = container.querySelector<HTMLHeadingElement>("#notification-heading")!;
    expect(document.activeElement).toBe(heading);
    expect(container.textContent).toContain("Choose an option");
    expect(container.textContent).toContain("Historical input request");
    const clear = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Clear",
    )!;
    await act(async () => root.render(<NotificationArea connection="reconnecting" />));
    expect(unavailable(clear)).toBe(true);
    expect(container.textContent).toContain("History may be out of date or unavailable.");
    await act(async () => root.render(<NotificationArea connection="connected" />));
    expect(unavailable(clear)).toBe(false);
    await act(async () => clear.click());
    expect(container.textContent).toContain("Choose an option");
    expect(container.textContent).not.toContain("Input requested");
    const close = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Close notifications",
    )!;
    close.focus();
    pending = [];
    await act(async () => publishNotificationEvent("pending-change"));
    expect(document.activeElement).toBe(close);
    expect(container.textContent).not.toContain("Currently needing attention");
    await act(async () => root.render(<NotificationArea connection="reconnecting" />));
    expect(container.textContent).toContain("Pending inputs are unavailable or being refreshed.");
    pending = [
      {
        id: "new",
        sessionId: "other",
        title: "New question",
        method: "select",
        cwd: "C:\\project",
      },
    ];
    await act(async () => root.render(<NotificationArea connection="connected" />));
    expect(container.textContent).toContain("New question");
    expect(document.activeElement).toBe(close);
    await act(async () =>
      close.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      ),
    );
    expect(document.activeElement).toBe(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

it("keeps normal panel content quiet and gives each item a heading", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url.endsWith("/pending"))
        return Response.json([
          { id: "p", sessionId: "s", title: "Choose an option", method: "select", cwd: "C:\\p" },
        ]);
      if (url.endsWith("/status")) return Response.json({ writeFailures: 0 });
      return Response.json({
        entries: [
          {
            id: "n",
            source: "backend",
            kind: "error",
            message: "Tool failed",
            createdAt: "2026-01-01T00:00:00.000Z",
          },
        ],
      });
    }),
  );
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<NotificationArea connection="connected" />));
    await act(async () => container.querySelector("button")!.click());
    const headings = [...container.querySelectorAll("h4")].map((heading) => heading.textContent);
    expect(headings.some((text) => text?.includes("Choose an option"))).toBe(true);
    expect(headings.some((text) => text?.includes("Tool failed"))).toBe(true);
    expect(container.textContent).not.toContain("History is shared with everyone");
    expect(container.textContent).not.toContain("Frontend notifications waiting to send: 0");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

it("toggles notifications with Alt+Shift+N except during modal, repeat, or composition", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url.endsWith("/pending")) return Response.json([]);
      if (url.endsWith("/status")) return Response.json({ writeFailures: 0 });
      return Response.json({ entries: [] });
    }),
  );
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const shortcut = (options: KeyboardEventInit = {}) =>
    new KeyboardEvent("keydown", {
      key: "N",
      altKey: true,
      shiftKey: true,
      bubbles: true,
      cancelable: true,
      ...options,
    });
  try {
    await act(async () => root.render(<NotificationArea connection="connected" />));
    const trigger = container.querySelector<HTMLButtonElement>("button")!;
    expect(trigger.getAttribute("aria-keyshortcuts")).toBe("Alt+Shift+N");
    await act(async () => window.dispatchEvent(shortcut({ repeat: true })));
    await act(async () => window.dispatchEvent(shortcut({ isComposing: true })));
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    const dialog = document.body.appendChild(document.createElement("div"));
    dialog.setAttribute("role", "dialog");
    const blocked = shortcut();
    await act(async () => window.dispatchEvent(blocked));
    expect(blocked.defaultPrevented).toBe(false);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    dialog.remove();
    const open = shortcut();
    await act(async () => window.dispatchEvent(open));
    expect(open.defaultPrevented).toBe(true);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(container.querySelector("#notification-heading"));
    await act(async () => window.dispatchEvent(shortcut()));
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(trigger);
    await act(async () => window.dispatchEvent(shortcut()));
    trigger.focus();
    const notify = vi.fn();
    Object.defineProperty(document, "ariaNotify", { configurable: true, value: notify });
    await act(async () => window.dispatchEvent(shortcut()));
    expect(document.activeElement).toBe(trigger);
    expect(notify).toHaveBeenLastCalledWith("Notifications closed.");
  } finally {
    Reflect.deleteProperty(document, "ariaNotify");
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

it("moves focus to a neighbouring notification after clearing one", async () => {
  let entries = ["oldest", "middle", "newest"].map((id) => ({
    id,
    source: "backend",
    kind: "error",
    message: id,
    createdAt: "2026-01-01T00:00:00.000Z",
  }));
  let held: Promise<void> | undefined;
  let release!: () => void;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        const { value } = JSON.parse(init.body as string) as { value: string };
        entries = entries.filter((entry) => entry.id !== value);
        return Response.json({ ok: true });
      }
      if (url.endsWith("/pending")) return Response.json([]);
      if (url.endsWith("/status")) return Response.json({ writeFailures: 0 });
      await held;
      return Response.json({ entries });
    }),
  );
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const clear = (message: string) =>
    container.querySelector<HTMLButtonElement>(`[aria-label="Clear notification: ${message}"]`)!;
  try {
    await act(async () => root.render(<NotificationArea connection="connected" />));
    await act(async () => container.querySelector("button")!.click());
    clear("middle").focus();
    held = new Promise((resolve) => (release = resolve));
    await act(async () => clear("middle").click());
    // Browsers drop focus from a button that becomes disabled.
    const disabled = document.activeElement as HTMLButtonElement;
    disabled.disabled = false;
    disabled.blur();
    disabled.disabled = true;
    await act(async () => release());
    expect(document.activeElement).toBe(clear("oldest"));
    await act(async () => clear("oldest").click());
    expect(document.activeElement).toBe(clear("newest"));
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

it("shows queued notification delivery only when it needs attention", async () => {
  const snapshot = vi.spyOn(notificationDelivery, "snapshot").mockReturnValue({
    queued: 2,
    sending: false,
    overflow: 0,
    failed: 0,
    uncertain: 0,
    message: "",
  });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<NotificationArea connection="connecting" />));
    await act(async () => container.querySelector("button")!.click());
    expect(container.textContent).toContain("Frontend notifications waiting to send: 2");
    expect(container.textContent).toContain("Closing this frontend before delivery");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    snapshot.mockRestore();
  }
});

it("shows a delivery problem once while the panel is open", async () => {
  const snapshot = vi.spyOn(notificationDelivery, "snapshot").mockReturnValue({
    queued: 0,
    sending: false,
    overflow: 0,
    failed: 0,
    uncertain: 0,
    message: "Cannot save a notification.",
  });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<NotificationArea connection="connecting" />));
    await act(async () => container.querySelector("button")!.click());
    expect(container.textContent?.split("Cannot save a notification.")).toHaveLength(2);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    snapshot.mockRestore();
  }
});

it("displays session names in current items and recognizable historical messages", async () => {
  const entries = [
    {
      id: "one",
      source: "backend",
      kind: "error",
      message: "Session abc: Tool read failed.",
      sessionId: "abc",
      createdAt: "2026-01-01T00:00:00.000Z",
    },
    {
      id: "two",
      source: "backend",
      kind: "error",
      message: "Deletion failed Session: missing",
      sessionId: "missing",
      createdAt: "2026-01-01T00:00:00.000Z",
    },
    {
      id: "three",
      source: "backend",
      kind: "info",
      message: "The literal abc is unrelated.",
      sessionId: "abc",
      createdAt: "2026-01-01T00:00:00.000Z",
    },
  ];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url.endsWith("/pending"))
        return Response.json([
          { id: "p", sessionId: "abc", title: "Question", method: "input", cwd: "C:\\project" },
        ]);
      if (url.endsWith("/status")) return Response.json({ writeFailures: 0 });
      return Response.json({ entries });
    }),
  );
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <NotificationArea
          connection="connected"
          conversation={{
            type: "conversation-state",
            session: {
              sessionId: "abc",
              cwd: "C:\\project",
              name: "Project",
              status: "ready",
              idle: true,
              inputs: [],
              diagnostics: [],
              entries: [],
            },
          }}
        />,
      ),
    );
    await act(async () => container.querySelector("button")!.click());
    expect(container.textContent).toContain("Session Project: Tool read failed.");
    expect(container.textContent).toContain("Session: Project");
    expect(container.textContent).toContain("Deletion failed Session: Unavailable session");
    expect(container.textContent).toContain("The literal abc is unrelated.");
    expect(entries[0]?.message).toBe("Session abc: Tool read failed.");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

it("shows live requests and storage failures even if history cannot be read", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url.endsWith("/pending"))
        return Response.json([
          {
            id: "request",
            sessionId: "session",
            title: "Question",
            method: "input",
            cwd: "C:\\project",
          },
        ]);
      if (url.endsWith("/status")) return Response.json({ writeFailures: 1 });
      return Response.json({ error: { message: "Invalid history" } }, { status: 500 });
    }),
  );
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<NotificationArea connection="connected" />));
    await act(async () => container.querySelector("button")!.click());
    expect(container.textContent).toContain("Question");
    expect(container.textContent).toContain("Cannot load notification history.");
    expect(container.textContent).toContain("1 backend notification save failed");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

it("shows pending inputs and storage status while history is still loading", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) => {
      if (url.endsWith("/pending"))
        return Promise.resolve(
          Response.json([
            {
              id: "request",
              sessionId: "session",
              title: "Question",
              method: "input",
              cwd: "C:\\project",
            },
          ]),
        );
      if (url.endsWith("/status")) return Promise.resolve(Response.json({ writeFailures: 1 }));
      return new Promise<Response>(() => {});
    }),
  );
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<NotificationArea connection="connected" />));
    await act(async () => container.querySelector("button")!.click());
    expect(container.textContent).toContain("Question");
    expect(container.textContent).toContain("1 backend notification save failed");
    expect(container.textContent).toContain("History may be out of date or unavailable.");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

it("announces each notification save failure once while status reloads", async () => {
  let writeFailures = 1;
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) =>
      Promise.resolve(Response.json(url.endsWith("/status") ? { writeFailures } : [])),
    ),
  );
  const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const announce = vi.fn();
  Object.assign(document, { ariaNotify: announce });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<NotificationArea connection="connected" />));
    expect(announce).toHaveBeenCalledExactlyOnceWith(
      "1 backend notification save failed since startup. It may be missing from history.",
    );
    await act(async () => publishNotificationEvent("change"));
    writeFailures = 2;
    await act(async () => publishNotificationEvent("error"));
    expect(container.textContent).toContain("2 backend notification saves failed since startup.");
    expect(announce.mock.calls).toEqual([
      ["1 backend notification save failed since startup. It may be missing from history."],
      ["The backend could not save a notification. It may be missing from history."],
    ]);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    Reflect.deleteProperty(document, "ariaNotify");
    focused.mockRestore();
    vi.unstubAllGlobals();
  }
});

it("ignores an older history response after a newer notification change", async () => {
  let resolveFirst!: (response: Response) => void;
  let historyRequests = 0;
  const entry = (message: string) => ({
    id: message,
    source: "backend",
    kind: "info",
    message,
    createdAt: "2026-01-01T00:00:00.000Z",
  });
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) => {
      if (url.endsWith("/pending")) return Promise.resolve(Response.json([]));
      if (url.endsWith("/status")) return Promise.resolve(Response.json({ writeFailures: 0 }));
      if (historyRequests++ === 0)
        return new Promise<Response>((resolve) => {
          resolveFirst = resolve;
        });
      return Promise.resolve(Response.json({ entries: [entry("Newer")] }));
    }),
  );
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<NotificationArea connection="connected" />));
    await act(async () => container.querySelector("button")!.click());
    await act(async () => publishNotificationEvent("change"));
    expect(container.textContent).toContain("Newer");
    await act(async () => resolveFirst(Response.json({ entries: [entry("Older")] })));
    expect(container.textContent).toContain("Newer");
    expect(container.textContent).not.toContain("Older");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

it("ignores a history response owned by a previous backend", async () => {
  let resolveHistory!: (response: Response) => void;
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) => {
      if (url.endsWith("/pending")) return Promise.resolve(Response.json([]));
      if (url.endsWith("/status")) return Promise.resolve(Response.json({ writeFailures: 0 }));
      return new Promise<Response>((resolve) => {
        resolveHistory = resolve;
      });
    }),
  );
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<NotificationArea connection="connected" />));
    await act(async () => container.querySelector("button")!.click());
    setRemoteMode(false);
    await act(async () =>
      resolveHistory(
        Response.json({
          entries: [
            {
              id: "old",
              source: "backend",
              kind: "info",
              message: "Previous backend",
              createdAt: "2026-01-01T00:00:00.000Z",
            },
          ],
        }),
      ),
    );
    expect(container.textContent).not.toContain("Previous backend");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    setRemoteMode(false);
    vi.unstubAllGlobals();
  }
});
