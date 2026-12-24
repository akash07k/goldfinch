// @vitest-environment happy-dom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { DesktopWarnings } from "./desktop-warnings";

vi.mock("../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

it("dismisses one warning at a time and shows it again if it recurs", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const render = (warnings: string[]) =>
    act(async () => root.render(<DesktopWarnings warnings={warnings} />));
  const buttons = () => [...container.querySelectorAll("button")];
  try {
    await render(["Local network access is enabled.", "Warning A", "Warning B"]);
    expect(buttons()).toHaveLength(2);
    await act(async () => buttons()[0].click());
    expect(container.textContent).not.toContain("Warning A");
    expect(container.textContent).toContain("Local network access is enabled.");
    expect(document.activeElement).toBe(buttons()[0]);
    await render(["Local network access is enabled.", "Warning A", "Warning B"]);
    expect(container.textContent).not.toContain("Warning A");
    await render(["Warning B"]);
    await render(["Warning A", "Warning B"]);
    expect(container.textContent).toContain("Warning A");
    await act(async () => buttons()[1].click());
    await act(async () => buttons()[0].click());
    expect(document.activeElement).toBe(container.querySelector("section"));
    expect(container.textContent).toContain("All desktop warnings dismissed.");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
