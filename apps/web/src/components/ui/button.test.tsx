// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { Button } from "./button";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("keeps focus on a button that becomes disabled and ignores its activation", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const click = vi.fn();
  const submit = vi.fn((event) => event.preventDefault());
  const render = (disabled: boolean) => (
    <form onSubmit={submit}>
      <Button type="submit" disabled={disabled} onClick={click}>
        Save
      </Button>
    </form>
  );
  try {
    await act(async () => root.render(render(false)));
    const button = container.querySelector("button")!;
    button.focus();
    await act(async () => root.render(render(true)));
    expect(document.activeElement).toBe(button);
    expect(button.getAttribute("aria-disabled")).toBe("true");
    await act(async () => button.click());
    expect(click).not.toHaveBeenCalled();
    expect(submit).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
