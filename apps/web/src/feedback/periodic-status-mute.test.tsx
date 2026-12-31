// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import type { ConversationState } from "contracts";
import { SessionStatus } from "../sessions/presentation/session-status";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("mutes automatic progress without muting an explicit status request", async () => {
  vi.useFakeTimers();
  const notify = vi.fn();
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  Object.defineProperty(document, "ariaNotify", { configurable: true, value: notify });
  const container = document.body.appendChild(document.createElement("div"));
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
  };
  try {
    await act(async () =>
      root.render(
        <SessionStatus
          session={session}
          connected
          progressSpeechMuted
          feedback={{ periodicIntervalSeconds: 2 }}
        />,
      ),
    );
    await act(async () => vi.advanceTimersByTime(6000));
    expect(notify).not.toHaveBeenCalled();
    await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "F4" })));
    expect(notify).toHaveBeenCalledWith(expect.stringContaining("Session streaming."));
  } finally {
    await act(async () => root.unmount());
    container.remove();
    Reflect.deleteProperty(document, "ariaNotify");
    focus.mockRestore();
    vi.useRealTimers();
  }
});
