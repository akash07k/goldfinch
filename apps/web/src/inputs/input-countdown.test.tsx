// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import type { ConversationState, InputRequest } from "contracts";
import { announceForeground, isForeground } from "../feedback/foreground-announcement";
import { toastForeground } from "../feedback/foreground-toast";
import { InputCountdown } from "./input-countdown";
import { InputRequests } from "./input-requests";

vi.mock("../feedback/foreground-announcement", () => ({
  announceForeground: vi.fn(),
  isForeground: vi.fn(() => true),
}));
vi.mock("../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("announces one current warning when returning after missed thresholds", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const warned = new Set<number>();
  const warningSeconds = [60, 10];
  try {
    await act(async () =>
      root.render(
        <InputCountdown
          expiresAt={65_000}
          visible
          warningSeconds={warningSeconds}
          warned={warned}
        />,
      ),
    );
    vi.mocked(isForeground).mockReturnValue(false);
    await act(async () => vi.advanceTimersByTime(58_000));
    expect(announceForeground).not.toHaveBeenCalled();
    vi.mocked(isForeground).mockReturnValue(true);
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(announceForeground).toHaveBeenCalledExactlyOnceWith("7 seconds remaining.");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.mocked(isForeground).mockReturnValue(true);
    vi.clearAllMocks();
  }
});

it("detects a missed warning on return when the timer was suspended", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const warned = new Set<number>();
  try {
    vi.mocked(isForeground).mockReturnValue(false);
    await act(async () =>
      root.render(
        <InputCountdown expiresAt={30_000} visible warningSeconds={[15]} warned={warned} />,
      ),
    );
    vi.setSystemTime(23_000);
    await act(async () =>
      root.render(
        <InputCountdown expiresAt={30_000} visible warningSeconds={[15]} warned={warned} />,
      ),
    );
    vi.mocked(isForeground).mockReturnValue(true);
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(announceForeground).toHaveBeenCalledExactlyOnceWith("7 seconds remaining.");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.mocked(isForeground).mockReturnValue(true);
    vi.clearAllMocks();
  }
});

it("does not catch up expired, disabled, or already-passed warnings", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    const warned = new Set<number>();
    vi.mocked(isForeground).mockReturnValue(false);
    await act(async () =>
      root.render(
        <InputCountdown expiresAt={20_000} visible warningSeconds={[60]} warned={warned} />,
      ),
    );
    await act(async () => vi.advanceTimersByTime(2_000));
    vi.mocked(isForeground).mockReturnValue(true);
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(announceForeground).not.toHaveBeenCalled();

    vi.mocked(isForeground).mockReturnValue(false);
    await act(async () =>
      root.render(
        <InputCountdown expiresAt={20_000} visible warningSeconds={[15]} warned={warned} />,
      ),
    );
    await act(async () => vi.advanceTimersByTime(4_000));
    expect(warned.has(15)).toBe(true);
    await act(async () =>
      root.render(
        <InputCountdown expiresAt={20_000} visible warningSeconds={[]} warned={warned} />,
      ),
    );
    vi.mocked(isForeground).mockReturnValue(true);
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(announceForeground).not.toHaveBeenCalled();

    vi.mocked(isForeground).mockReturnValue(false);
    await act(async () =>
      root.render(
        <InputCountdown expiresAt={20_000} visible warningSeconds={[10]} warned={warned} />,
      ),
    );
    await act(async () => vi.advanceTimersByTime(15_000));
    expect(warned.has(10)).toBe(true);
    vi.mocked(isForeground).mockReturnValue(true);
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(announceForeground).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.mocked(isForeground).mockReturnValue(true);
    vi.clearAllMocks();
  }
});

it("shows a countdown and warns once per threshold across deferral", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
  const request: InputRequest = {
    id: "request",
    sessionId: "session",
    method: "input",
    title: "Input",
    expiresAt: 65_000,
  };
  const session: ConversationState["session"] = {
    sessionId: "session",
    cwd: "C:\\project",
    status: "ready",
    idle: false,
    inputs: [request],
    diagnostics: [],
    entries: [],
  };
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const button = (label: string) => {
    const found = [...document.querySelectorAll("button")].find(
      (item) => item.textContent === label,
    );
    if (!found) throw new Error(`Missing button: ${label}`);
    return found;
  };
  try {
    await act(async () => root.render(<InputRequests session={session} connected />));
    expect(document.body.textContent).toContain("65 seconds remaining");
    await act(async () => vi.advanceTimersByTime(5_000));
    expect(announceForeground).toHaveBeenCalledWith("60 seconds remaining.");
    await act(async () => button("Handle later").click());
    await act(async () => vi.advanceTimersByTime(40_000));
    await act(async () => button("Answer pending input").click());
    expect(document.body.textContent).toContain("20 seconds remaining");
    await act(async () => vi.advanceTimersByTime(10_000));
    expect(announceForeground).toHaveBeenCalledWith("10 seconds remaining.");
    expect(
      vi.mocked(announceForeground).mock.calls.filter(([text]) => text.includes("remaining.")),
    ).toHaveLength(2);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.clearAllMocks();
  }
});

it("hides the countdown and honors custom or disabled warnings", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
  const request: InputRequest = {
    id: "request",
    sessionId: "session",
    method: "confirm",
    title: "Confirm",
    message: "Proceed?",
    expiresAt: 20_000,
  };
  const session: ConversationState["session"] = {
    sessionId: "session",
    cwd: "C:\\project",
    status: "ready",
    idle: false,
    inputs: [request],
    diagnostics: [],
    entries: [],
  };
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <InputRequests
          session={session}
          connected
          feedback={{ inputCountdown: false, inputWarningSeconds: [15, 5] }}
        />,
      ),
    );
    expect(document.body.textContent).not.toContain("seconds remaining");
    await act(async () => vi.advanceTimersByTime(5_000));
    expect(announceForeground).toHaveBeenCalledWith("15 seconds remaining.");
    await act(async () =>
      root.render(
        <InputRequests
          session={session}
          connected
          feedback={{ inputCountdown: false, inputWarningSeconds: [] }}
        />,
      ),
    );
    await act(async () => vi.advanceTimersByTime(10_000));
    expect(announceForeground).not.toHaveBeenCalledWith("5 seconds remaining.");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.clearAllMocks();
  }
});

it("reports an expired submission once when the pending request disappears", async () => {
  vi.mocked(toastForeground).mockReturnValue(true);
  const request: InputRequest = {
    id: "request",
    sessionId: "session",
    method: "input",
    title: "Input",
    expiresAt: Date.now() - 1,
  };
  const session: ConversationState["session"] = {
    sessionId: "session",
    cwd: "C:\\project",
    status: "ready",
    idle: false,
    inputs: [request],
    diagnostics: [],
    entries: [],
  };
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<InputRequests session={session} connected />));
    const submit = [...document.querySelectorAll("button")].find(
      (item) => item.textContent === "Submit",
    );
    if (!submit) throw new Error("Missing submit button");
    await act(async () => submit.click());
    await act(async () => submit.click());
    await act(async () =>
      root.render(<InputRequests session={{ ...session, inputs: [] }} connected />),
    );
    expect(toastForeground).toHaveBeenCalledExactlyOnceWith(
      "This input request has expired.",
      "error",
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  }
});
