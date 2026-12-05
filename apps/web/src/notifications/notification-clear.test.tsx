// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { toastForeground } from "../feedback/foreground-toast";
import { setRemoteController, setRemoteMode } from "../platform/http";
import { NotificationArea } from "./notification-area";
import { notificationDelivery, publishNotificationEvent } from "./notification-client";

vi.mock("../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const entry = {
  id: "history",
  source: "backend",
  kind: "error",
  message: "Something failed",
  createdAt: "2026-01-01T00:00:00.000Z",
};
const input = {
  id: "input",
  sessionId: "session",
  title: "Pending question",
  method: "input",
  cwd: "C:\\project",
};

function button(name: string) {
  const found = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (item) => item.textContent === name,
  );
  if (!found) throw new Error(`Missing button: ${name}`);
  return found;
}

it("waits for acknowledgment before reporting or moving focus after clearing one item", async () => {
  let resolve!: (response: Response) => void;
  let entries = [entry];
  const record = vi.spyOn(notificationDelivery, "record").mockImplementation(() => {});
  const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      if (init?.method === "POST")
        return new Promise<Response>((complete) => {
          resolve = complete;
        });
      if (url.endsWith("/pending")) return Promise.resolve(Response.json([input]));
      if (url.endsWith("/status")) return Promise.resolve(Response.json({ writeFailures: 0 }));
      return Promise.resolve(Response.json({ entries }));
    }),
  );
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<NotificationArea connection="connected" />));
    await act(async () => button("Notifications (1 pending)").click());
    const clear = button("Clear");
    clear.focus();
    await act(async () => clear.click());
    expect(document.activeElement).toBe(clear);
    expect(toastForeground).not.toHaveBeenCalledWith("Notification cleared.", "success");
    entries = [];
    await act(async () => resolve(Response.json({ ok: true })));
    expect(toastForeground).toHaveBeenCalledWith("Notification cleared.", "success");
    expect(document.activeElement).toBe(container.querySelector("#notification-heading"));
    expect(container.textContent).toContain("Pending question");
    expect(record).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    record.mockRestore();
    focused.mockRestore();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  }
});

it("reports an uncertain clear without removing the item or moving focus", async () => {
  const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      if (init?.method === "POST") return Promise.reject(new TypeError("Connection lost"));
      if (url.endsWith("/pending")) return Promise.resolve(Response.json([input]));
      if (url.endsWith("/status")) return Promise.resolve(Response.json({ writeFailures: 0 }));
      return Promise.resolve(Response.json({ entries: [entry] }));
    }),
  );
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<NotificationArea connection="connected" />));
    await act(async () => button("Notifications (1 pending)").click());
    const clear = button("Clear");
    clear.focus();
    await act(async () => clear.click());
    expect(container.textContent).toContain("Something failed");
    expect(container.textContent).toContain("result is uncertain");
    expect(document.activeElement).toBe(clear);
    expect(toastForeground).toHaveBeenCalledWith(
      expect.stringContaining("uncertain"),
      "error",
      false,
    );
    expect(toastForeground).not.toHaveBeenCalledWith("Notification cleared.", "success");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    focused.mockRestore();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  }
});

it("does not steal focus when the user moves before a clear completes", async () => {
  let resolve!: (response: Response) => void;
  let entries = [entry];
  const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      if (init?.method === "POST")
        return new Promise<Response>((complete) => {
          resolve = complete;
        });
      if (url.endsWith("/pending")) return Promise.resolve(Response.json([input]));
      if (url.endsWith("/status")) return Promise.resolve(Response.json({ writeFailures: 0 }));
      return Promise.resolve(Response.json({ entries }));
    }),
  );
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<NotificationArea connection="connected" />));
    await act(async () => button("Notifications (1 pending)").click());
    const clear = button("Clear");
    clear.focus();
    await act(async () => clear.click());
    const close = button("Close notifications");
    close.focus();
    entries = [];
    await act(async () => resolve(Response.json({ ok: true })));
    expect(document.activeElement).toBe(close);
    expect(toastForeground).toHaveBeenCalledWith("Notification cleared.", "success");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    focused.mockRestore();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  }
});

it("keeps the focused clear control until acknowledgment while showing other history updates", async () => {
  let resolve!: (response: Response) => void;
  let entries = [entry];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      if (init?.method === "POST")
        return new Promise<Response>((complete) => {
          resolve = complete;
        });
      if (url.endsWith("/pending")) return Promise.resolve(Response.json([input]));
      if (url.endsWith("/status")) return Promise.resolve(Response.json({ writeFailures: 0 }));
      return Promise.resolve(Response.json({ entries }));
    }),
  );
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<NotificationArea connection="connected" />));
    await act(async () => button("Notifications (1 pending)").click());
    const clear = button("Clear");
    clear.focus();
    await act(async () => clear.click());
    entries = [{ ...entry, id: "new", message: "Later notification" }];
    await act(async () => publishNotificationEvent("change"));
    expect(document.activeElement).toBe(clear);
    expect(container.textContent).toContain("Something failed");
    expect(container.textContent).toContain("Later notification");
    await act(async () => resolve(Response.json({ ok: true })));
    expect(document.activeElement).toBe(container.querySelector("#notification-heading"));
    expect(container.textContent).not.toContain("Something failed");
    expect(container.textContent).toContain("Later notification");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  }
});

it("reports an uncertain clear when disconnection precedes the request failure", async () => {
  let reject!: (error: Error) => void;
  vi.mocked(toastForeground).mockReturnValue(true);
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      if (init?.method === "POST")
        return new Promise<Response>((_, fail) => {
          reject = fail;
        });
      if (url.endsWith("/pending")) return Promise.resolve(Response.json([input]));
      if (url.endsWith("/status")) return Promise.resolve(Response.json({ writeFailures: 0 }));
      return Promise.resolve(Response.json({ entries: [entry] }));
    }),
  );
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<NotificationArea connection="connected" />));
    await act(async () => button("Notifications (1 pending)").click());
    await act(async () => button("Clear").click());
    await act(async () => root.render(<NotificationArea connection="reconnecting" />));
    await act(async () => reject(new TypeError("Connection lost")));
    expect(container.textContent).toContain("result is uncertain");
    expect(toastForeground).toHaveBeenCalledWith(
      expect.stringContaining("result is uncertain"),
      "error",
      false,
    );
    expect(toastForeground).not.toHaveBeenCalledWith("Notification cleared.", "success");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  }
});

it("keeps a previous backend's uncertain clear warning after clearing on another backend", async () => {
  let reject!: (error: Error) => void;
  let attempts = 0;
  vi.mocked(toastForeground).mockReturnValue(true);
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        attempts++;
        if (attempts === 1) {
          return new Promise<Response>((_, fail) => {
            reject = fail;
          });
        }
        if (attempts === 2) return Promise.reject(new TypeError("Other backend lost"));
        return Promise.resolve(Response.json({ ok: true }));
      }
      if (url.endsWith("/pending")) return Promise.resolve(Response.json([input]));
      if (url.endsWith("/status")) return Promise.resolve(Response.json({ writeFailures: 0 }));
      return Promise.resolve(Response.json({ entries: [entry] }));
    }),
  );
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<NotificationArea connection="connected" />));
    await act(async () => button("Notifications (1 pending)").click());
    await act(async () => button("Clear").click());
    setRemoteMode(true, "https://other.example");
    setRemoteController("other-controller");
    await act(async () => reject(new TypeError("Connection lost")));
    expect(container.textContent).toContain("original backend's history");
    await act(async () => publishNotificationEvent("change"));
    await act(async () => button("Clear").click());
    expect(container.textContent).toContain("original backend's history");
    expect(container.textContent).toContain("Other backend lost");
    await act(async () => button("Clear").click());
    expect(container.textContent).toContain("original backend's history");
    expect(container.textContent).not.toContain("Other backend lost");
    expect(toastForeground).toHaveBeenCalledWith("Notification cleared.", "success");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    setRemoteMode(false);
    vi.unstubAllGlobals();
    vi.resetAllMocks();
  }
});

it("announces an unfocused clear failure once when focus returns", async () => {
  let foreground = false;
  vi.mocked(toastForeground).mockImplementation(() => foreground);
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      if (init?.method === "POST") return Promise.reject(new TypeError("Connection lost"));
      if (url.endsWith("/pending")) return Promise.resolve(Response.json([input]));
      if (url.endsWith("/status")) return Promise.resolve(Response.json({ writeFailures: 0 }));
      return Promise.resolve(Response.json({ entries: [entry] }));
    }),
  );
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<NotificationArea connection="connected" />));
    await act(async () => button("Notifications (1 pending)").click());
    await act(async () => button("Clear").click());
    expect(container.textContent).toContain("result is uncertain");
    vi.mocked(toastForeground).mockClear();
    foreground = true;
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(toastForeground).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining("result is uncertain"),
      "error",
      false,
    );
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    expect(toastForeground).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    vi.resetAllMocks();
  }
});

it("reports a clear acknowledgment from a previous backend without changing current history", async () => {
  let resolve!: (response: Response) => void;
  vi.mocked(toastForeground).mockReturnValue(true);
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      if (init?.method === "POST")
        return new Promise<Response>((complete) => {
          resolve = complete;
        });
      if (url.endsWith("/pending")) return Promise.resolve(Response.json([input]));
      if (url.endsWith("/status")) return Promise.resolve(Response.json({ writeFailures: 0 }));
      return Promise.resolve(Response.json({ entries: [entry] }));
    }),
  );
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<NotificationArea connection="connected" />));
    await act(async () => button("Notifications (1 pending)").click());
    await act(async () => button("Clear").click());
    setRemoteMode(false);
    await act(async () => resolve(Response.json({ ok: true })));
    expect(container.textContent).toContain("Something failed");
    expect(toastForeground).not.toHaveBeenCalledWith("Notification cleared.", "success");
    expect(toastForeground).toHaveBeenCalledWith(
      "Notification cleared on the original backend.",
      "success",
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
    setRemoteMode(false);
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  }
});

it("reports an acknowledged clear after disconnection without changing current history", async () => {
  let resolve!: (response: Response) => void;
  vi.mocked(toastForeground).mockReturnValue(true);
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      if (init?.method === "POST")
        return new Promise<Response>((complete) => {
          resolve = complete;
        });
      if (url.endsWith("/pending")) return Promise.resolve(Response.json([input]));
      if (url.endsWith("/status")) return Promise.resolve(Response.json({ writeFailures: 0 }));
      return Promise.resolve(Response.json({ entries: [entry] }));
    }),
  );
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<NotificationArea connection="connected" />));
    await act(async () => button("Notifications (1 pending)").click());
    await act(async () => button("Clear").click());
    await act(async () => root.render(<NotificationArea connection="reconnecting" />));
    await act(async () => resolve(Response.json({ ok: true })));
    expect(container.textContent).toContain("Something failed");
    expect(toastForeground).toHaveBeenCalledWith("Notification cleared.", "success");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    vi.resetAllMocks();
  }
});

it("announces an acknowledged unfocused clear once when focus returns", async () => {
  let foreground = false;
  vi.mocked(toastForeground).mockImplementation(() => foreground);
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      if (init?.method === "POST") return Promise.resolve(Response.json({ ok: true }));
      if (url.endsWith("/pending")) return Promise.resolve(Response.json([input]));
      if (url.endsWith("/status")) return Promise.resolve(Response.json({ writeFailures: 0 }));
      return Promise.resolve(Response.json({ entries: [entry] }));
    }),
  );
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<NotificationArea connection="connected" />));
    await act(async () => button("Notifications (1 pending)").click());
    await act(async () => button("Clear").click());
    vi.mocked(toastForeground).mockClear();
    foreground = true;
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(toastForeground).toHaveBeenCalledExactlyOnceWith("Notification cleared.", "success");
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    expect(toastForeground).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    vi.resetAllMocks();
  }
});

it("identifies the original backend if it changes before deferred confirmation", async () => {
  let foreground = false;
  vi.mocked(toastForeground).mockImplementation(() => foreground);
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      if (init?.method === "POST") return Promise.resolve(Response.json({ ok: true }));
      if (url.endsWith("/pending")) return Promise.resolve(Response.json([input]));
      if (url.endsWith("/status")) return Promise.resolve(Response.json({ writeFailures: 0 }));
      return Promise.resolve(Response.json({ entries: [entry] }));
    }),
  );
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<NotificationArea connection="connected" />));
    await act(async () => button("Notifications (1 pending)").click());
    await act(async () => button("Clear").click());
    setRemoteMode(true, "https://other.example");
    setRemoteController("other-controller");
    vi.mocked(toastForeground).mockClear();
    foreground = true;
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(toastForeground).toHaveBeenCalledExactlyOnceWith(
      "Notification cleared on the original backend.",
      "success",
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
    setRemoteMode(false);
    vi.unstubAllGlobals();
    vi.resetAllMocks();
  }
});

it("reports an acknowledged rejection without calling the result uncertain", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      if (init?.method === "POST")
        return Promise.resolve(
          Response.json({ error: { message: "Not allowed" } }, { status: 403 }),
        );
      if (url.endsWith("/pending")) return Promise.resolve(Response.json([input]));
      if (url.endsWith("/status")) return Promise.resolve(Response.json({ writeFailures: 0 }));
      return Promise.resolve(Response.json({ entries: [entry] }));
    }),
  );
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<NotificationArea connection="connected" />));
    await act(async () => button("Notifications (1 pending)").click());
    await act(async () => button("Clear").click());
    expect(container.textContent).toContain("Cannot clear notification: Not allowed");
    expect(container.textContent).not.toContain("result is uncertain");
    expect(container.textContent).toContain("Something failed");
    expect(toastForeground).toHaveBeenCalledWith(
      "Cannot clear notification: Not allowed",
      "error",
      false,
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  }
});

it("requires confirmation to clear shared history and preserves pending inputs", async () => {
  let entries = [entry];
  let resolveRefresh!: (response: Response) => void;
  let historyRequests = 0;
  const posts: unknown[] = [];
  const record = vi.spyOn(notificationDelivery, "record").mockImplementation(() => {});
  const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        if (typeof init.body !== "string") throw new Error("Missing notification action");
        posts.push(JSON.parse(init.body));
        entries = [];
        return Promise.resolve(Response.json({ ok: true }));
      }
      if (url.endsWith("/pending")) return Promise.resolve(Response.json([input]));
      if (url.endsWith("/status")) return Promise.resolve(Response.json({ writeFailures: 0 }));
      if (historyRequests++ > 0)
        return new Promise<Response>((complete) => {
          resolveRefresh = complete;
        });
      return Promise.resolve(Response.json({ entries }));
    }),
  );
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<NotificationArea connection="connected" />));
    await act(async () => button("Notifications (1 pending)").click());
    await act(async () => button("Clear all").click());
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("everyone");
    expect(posts).toEqual([]);
    await act(async () => button("Cancel").click());
    expect(posts).toEqual([]);
    await act(async () => button("Clear all").click());
    const confirm = button("Clear shared history");
    confirm.focus();
    await act(async () => confirm.click());
    expect(posts).toEqual([{ type: "clear" }]);
    expect(document.activeElement).toBe(container.querySelector("#notification-heading"));
    await act(async () => resolveRefresh(Response.json({ entries })));
    expect(document.activeElement).toBe(container.querySelector("#notification-heading"));
    expect(container.textContent).toContain("Pending question");
    expect(container.textContent).not.toContain("Something failed");
    expect(toastForeground).toHaveBeenCalledWith("Notification history cleared.", "success");
    expect(record).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    record.mockRestore();
    focused.mockRestore();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  }
});
