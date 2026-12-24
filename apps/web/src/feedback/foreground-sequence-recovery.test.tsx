// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { ForegroundSequenceRecovery } from "./foreground-sequence-recovery";

const mocks = vi.hoisted(() => ({ initialize: vi.fn(), toast: vi.fn() }));
vi.mock("./foreground-history", () => ({ initializeForegroundHistory: mocks.initialize }));
vi.mock("./foreground-toast", () => ({ toastForeground: mocks.toast }));
vi.mock("./foreground-sequence", () => ({
  onForegroundSequenceUnavailable: () => () => {},
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("keeps the retry available after failure and restores focus after recovery", async () => {
  mocks.initialize
    .mockRejectedValueOnce(new Error("not ready"))
    .mockRejectedValueOnce(new Error("not ready"))
    .mockResolvedValueOnce(undefined);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  try {
    await act(async () =>
      root.render(
        <>
          <button id="notifications-trigger">Notifications</button>
          <ForegroundSequenceRecovery failed />
        </>,
      ),
    );
    const retry = Array.from(container.querySelectorAll("button"))[1]!;
    retry.focus();
    await act(async () => retry.click());
    expect(container.textContent).toContain("Retry announcement history");
    await act(async () => retry.click());
    const failure = ["Cannot restore announcement history: not ready", "error", false];
    expect(mocks.toast.mock.calls).toEqual([failure, failure]);
    await act(async () => retry.click());
    expect(container.textContent).not.toContain("Retry announcement history");
    expect(document.activeElement?.id).toBe("notifications-trigger");
    expect(mocks.toast).toHaveBeenCalledWith("Announcement history restored.", "success");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    hasFocus.mockRestore();
    vi.resetAllMocks();
  }
});
