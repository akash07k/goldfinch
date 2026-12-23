// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { toastForeground } from "../../feedback/foreground-toast";
import { ReleaseNotes } from "./release-notes";

vi.mock("../../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
vi.mock("../../platform/platform", () => ({
  hasDesktop: () => true,
  openProviderUrl: vi.fn().mockRejectedValue(new Error("No browser")),
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("announces when the changelog cannot be opened", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<ReleaseNotes notes="" />));
    await act(async () => container.querySelector("a")!.click());
    const message = "Cannot open the changelog: No browser";
    expect(container.textContent).toContain(message);
    expect(toastForeground).toHaveBeenCalledWith(message, "error", false);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
