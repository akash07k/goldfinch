// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { ErrorScreen } from "./error-screen";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("offers a reload instead of an empty window when rendering fails", async () => {
  function Broken(): never {
    throw new Error("Cannot render");
  }
  const reload = vi.spyOn(window.location, "reload").mockImplementation(() => {});
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container, { onCaughtError: () => {} });
  await act(async () =>
    root.render(
      <ErrorScreen>
        <Broken />
      </ErrorScreen>,
    ),
  );
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("Reload to continue.");
  expect(document.activeElement).toBe(container.querySelector("button"));
  await act(async () => container.querySelector("button")!.click());
  expect(reload).toHaveBeenCalledOnce();
  await act(async () => root.unmount());
  container.remove();
});
