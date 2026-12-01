// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import type { ConversationState } from "contracts";
import { SessionStatus } from "../sessions/presentation/session-status";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("presents the active extension's working and status text without live regions", async () => {
  vi.useFakeTimers();
  const notify = vi.fn();
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  Object.defineProperty(document, "ariaNotify", { configurable: true, value: notify });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const session: NonNullable<ConversationState["session"]> = {
    sessionId: "one",
    cwd: "C:\\project",
    status: "ready",
    idle: false,
    activity: "streaming",
    inputs: [],
    diagnostics: [],
    entries: [],
    extensionUI: {
      statuses: [{ key: "status", text: "Indexed 3 files" }],
      workingMessage: "Indexing",
      widgets: [],
    },
  };
  try {
    await act(async () =>
      root.render(
        <SessionStatus session={session} connected feedback={{ periodicIntervalSeconds: 2 }} />,
      ),
    );
    const region = container.querySelector('[aria-label="Extension status"]')!;
    expect(region.textContent).toContain("Indexing");
    expect(region.textContent).toContain("Indexed 3 files");
    expect(region.querySelector("[aria-live]")).toBeNull();
    expect(notify).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTime(2000));
    expect(notify).toHaveBeenLastCalledWith("Indexing");
    await act(async () =>
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "F4", bubbles: true })),
    );
    expect(notify).toHaveBeenLastCalledWith(
      "Session streaming. Queue counts unavailable. Indexing",
    );
    await act(async () =>
      root.render(<SessionStatus session={{ ...session, activity: "waiting" }} connected />),
    );
    expect(container.textContent).not.toContain("Indexing");
    expect(container.textContent).toContain("Indexed 3 files");
    await act(async () =>
      root.render(
        <SessionStatus session={{ ...session, activity: "idle", idle: true }} connected />,
      ),
    );
    expect(container.textContent).not.toContain("Indexing");
    expect(container.textContent).toContain("Indexed 3 files");
    await act(async () =>
      root.render(<SessionStatus session={{ ...session, extensionUI: undefined }} connected />),
    );
    expect(container.querySelector('[aria-label="Extension status"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    Reflect.deleteProperty(document, "ariaNotify");
    focus.mockRestore();
    vi.useRealTimers();
  }
});

it("announces only the selected working session at the configured foreground interval", async () => {
  vi.useFakeTimers();
  const notify = vi.fn();
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  Object.defineProperty(document, "ariaNotify", { configurable: true, value: notify });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const session: NonNullable<ConversationState["session"]> = {
    sessionId: "one",
    cwd: "C:\\project",
    status: "ready",
    idle: false,
    activity: "streaming",
    queues: { steering: [], followUp: [] },
    inputs: [],
    diagnostics: [],
    entries: [],
  };
  try {
    await act(async () =>
      root.render(
        <SessionStatus session={session} connected feedback={{ periodicIntervalSeconds: 2 }} />,
      ),
    );
    await act(async () => vi.advanceTimersByTime(1999));
    expect(notify).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTime(1));
    const first = notify.mock.calls[0]?.[0];
    for (let index = 0; index < 9; index++) {
      await act(async () => vi.advanceTimersByTime(2000));
    }
    expect(new Set(notify.mock.calls.map(([message]) => message)).size).toBe(10);
    expect(notify.mock.calls.every(([message]) => !message.includes("queued"))).toBe(true);
    await act(async () => vi.advanceTimersByTime(2000));
    expect(notify).toHaveBeenLastCalledWith(first);
    notify.mockClear();
    await act(async () =>
      root.render(
        <SessionStatus
          session={{ ...session, activity: "working" }}
          connected
          feedback={{ periodicIntervalSeconds: 2 }}
        />,
      ),
    );
    for (let index = 0; index < 10; index++) {
      await act(async () => vi.advanceTimersByTime(2000));
    }
    expect(new Set(notify.mock.calls.map(([message]) => message)).size).toBe(10);
    expect(notify.mock.calls.every(([message]) => !/response/iu.test(message))).toBe(true);
    notify.mockClear();
    for (const activity of ["compacting", "stopping"] as const) {
      await act(async () =>
        root.render(
          <SessionStatus
            session={{ ...session, activity }}
            connected
            feedback={{ periodicIntervalSeconds: 2 }}
          />,
        ),
      );
      await act(async () => vi.advanceTimersByTime(2000));
      expect(notify).toHaveBeenLastCalledWith(`Session ${activity}.`);
    }
    notify.mockClear();
    await act(async () =>
      root.render(
        <SessionStatus
          session={{ ...session, activity: "waiting" }}
          connected
          feedback={{ periodicIntervalSeconds: 2 }}
        />,
      ),
    );
    await act(async () => vi.advanceTimersByTime(2000));
    expect(notify).toHaveBeenLastCalledWith("Waiting for input.");
    focus.mockReturnValue(false);
    await act(async () => window.dispatchEvent(new Event("blur")));
    await act(async () => vi.advanceTimersByTime(6000));
    expect(notify).toHaveBeenCalledOnce();
    focus.mockReturnValue(true);
    await act(async () => window.dispatchEvent(new Event("focus")));
    await act(async () => vi.advanceTimersByTime(2000));
    expect(notify).toHaveBeenCalledTimes(2);
    visibility.mockReturnValue("hidden");
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    await act(async () => vi.advanceTimersByTime(6000));
    expect(notify).toHaveBeenCalledTimes(2);
    visibility.mockReturnValue("visible");
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    await act(async () => vi.advanceTimersByTime(2000));
    expect(notify).toHaveBeenCalledTimes(3);
    await act(async () =>
      root.render(
        <SessionStatus session={session} connected feedback={{ periodicStatus: false }} />,
      ),
    );
    await act(async () => vi.advanceTimersByTime(10000));
    expect(notify).toHaveBeenCalledTimes(3);
    await act(async () =>
      root.render(<SessionStatus session={{ ...session, idle: true }} connected />),
    );
    await act(async () => vi.advanceTimersByTime(10000));
    expect(notify).toHaveBeenCalledTimes(3);
    await act(async () => root.render(<SessionStatus session={session} connected={false} />));
    await act(async () => vi.advanceTimersByTime(10000));
    expect(notify).toHaveBeenCalledTimes(3);
    await act(async () =>
      root.render(
        <SessionStatus
          session={session}
          connected
          feedback={{ periodicIntervalSeconds: 2_147_484 }}
        />,
      ),
    );
    await act(async () => vi.advanceTimersByTime(2_147_483_647));
    expect(notify).toHaveBeenCalledTimes(3);
    await act(async () => vi.advanceTimersByTime(353));
    expect(notify).toHaveBeenCalledTimes(4);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    Reflect.deleteProperty(document, "ariaNotify");
    focus.mockRestore();
    visibility.mockRestore();
    vi.useRealTimers();
  }
});
