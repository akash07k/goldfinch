// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { FeedbackConnectionStatus } from "./feedback-connection-status";
import { toastForeground } from "./foreground-toast";

vi.mock("./foreground-toast", () => ({ toastForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("omits routine connected status but keeps reconnect recovery focusable", async () => {
  const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const element = document.body.appendChild(document.createElement("div"));
  const root = createRoot(element);
  const retry = vi.fn();
  try {
    await act(async () =>
      root.render(<FeedbackConnectionStatus connected error="" onRetry={retry} />),
    );
    expect(element.textContent).not.toContain("Desktop feedback connected.");
    await act(async () =>
      root.render(
        <FeedbackConnectionStatus connected={false} error="Disconnected." onRetry={retry} />,
      ),
    );
    const button = element.querySelector("button")!;
    button.focus();
    await act(async () => button.click());
    await act(async () =>
      root.render(<FeedbackConnectionStatus connected error="" onRetry={retry} />),
    );
    expect(document.activeElement?.textContent).toBe("Desktop feedback connected.");
    expect(toastForeground).not.toHaveBeenCalled();
    expect(retry).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    element.remove();
    focused.mockRestore();
    vi.clearAllMocks();
  }
});
