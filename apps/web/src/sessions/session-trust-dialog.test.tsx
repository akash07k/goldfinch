// @vitest-environment happy-dom
import { act, createRef } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { unavailable } from "../test-support/unavailable";
import { loadSessionTrust, saveSessionTrust } from "../conversation/conversation";
import { announceForeground } from "../feedback/foreground-announcement";
import { toastForeground } from "../feedback/foreground-toast";
import { installQuitDraftBridge } from "../platform/quit-draft";
import { SessionTrustDialog, type SessionTrustControl } from "./session-trust-dialog";

vi.mock("../conversation/conversation", () => ({
  loadSessionTrust: vi.fn(),
  saveSessionTrust: vi.fn(),
}));
vi.mock("../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
vi.mock("../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("reports inherited trust, cancellation, save failure, and the effect of changes", async () => {
  vi.mocked(loadSessionTrust).mockResolvedValue({
    sessionId: "session",
    cwd: "C:\\project",
    activeTrusted: false,
    saved: { path: "C:\\", trusted: false },
  });
  vi.mocked(saveSessionTrust).mockRejectedValueOnce(new Error("Cannot write trust"));
  const control = createRef<SessionTrustControl>();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(<SessionTrustDialog sessionId="session" controlRef={control} />),
    );
    const show = () => control.current!.show("session", undefined, () => true);
    await expect(control.current!.show("session", "extra", () => true)).rejects.toThrow(
      "/trust takes no arguments",
    );
    expect(control.current!.show("other", undefined, () => true)).toBe(false);
    vi.mocked(loadSessionTrust).mockRejectedValueOnce(new Error("Cannot read trust"));
    await expect(show()).rejects.toThrow("Cannot read trust");
    await act(async () => {
      await show();
    });
    const button = (label: string) => {
      const result = [...document.querySelectorAll("button")].find(
        (item) => item.textContent === label,
      );
      if (!result) throw new Error(`Missing ${label}`);
      return result;
    };
    expect(document.body.textContent).toContain("Not trusted (C:\\)");
    expect(document.body.textContent).toContain("Current session: Not trusted");
    await act(async () => button("Close").click());
    expect(saveSessionTrust).not.toHaveBeenCalled();
    await act(async () => {
      await show();
    });
    await act(async () => button("Trust directory").click());
    expect(document.body.textContent).toContain("Cannot write trust");
    expect(document.querySelector('[role="alert"]')).toBeNull();
    expect(toastForeground).toHaveBeenCalledExactlyOnceWith(
      "Cannot write trust Close and reopen /trust to check the saved decision before retrying.",
      "error",
    );
    expect(unavailable(button("Trust directory"))).toBe(true);
    await act(async () => button("Close").click());
    await act(async () => {
      await show();
    });
    let finish!: () => void;
    vi.mocked(saveSessionTrust).mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    await act(async () => button("Trust directory").click());
    const reply = vi.fn().mockResolvedValue(undefined);
    const uninstall = installQuitDraftBridge(reply);
    try {
      await act(async () =>
        window.dispatchEvent(new CustomEvent("goldfinch:prepare-quit", { detail: "quit" })),
      );
      await vi.waitFor(() =>
        expect(reply).toHaveBeenCalledWith(
          "quit",
          "Wait for the trust decision to finish saving.",
          [],
        ),
      );
    } finally {
      uninstall();
    }
    await act(async () => finish());
    expect(saveSessionTrust).toHaveBeenLastCalledWith("session", true);
    expect(document.body.textContent).toContain("Trusted (C:\\project)");
    expect(document.body.textContent).toContain("Reopen affected sessions");
    expect(document.querySelector('[role="status"]')).toBeNull();
    expect(announceForeground).toHaveBeenCalledWith(
      "Saved trust for this directory in Pi's shared store. Reopen affected sessions for the change to take effect.",
    );
    expect(document.body.textContent).toContain("Current session: Not trusted");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
