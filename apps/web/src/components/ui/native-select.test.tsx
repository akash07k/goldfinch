// @vitest-environment happy-dom
import { act, createRef } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { unavailable } from "../../test-support/unavailable";
import { NativeSelect } from "./native-select";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("recreates an initially disabled select once, retaining its value and option states", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const ref = createRef<HTMLSelectElement>();
  const change = vi.fn();
  const render = (disabled: boolean) => (
    <NativeSelect ref={ref} disabled={disabled} value="one" onChange={change}>
      <option value="one">One</option>
      <option value="two" disabled>
        Two
      </option>
    </NativeSelect>
  );
  try {
    await act(async () => root.render(render(true)));
    const initial = ref.current;
    expect(unavailable(initial)).toBe(true);
    await act(async () => root.render(render(false)));
    const enabled = ref.current;
    expect(enabled).not.toBe(initial);
    expect(unavailable(enabled)).toBe(false);
    expect(enabled?.value).toBe("one");
    expect(unavailable(enabled?.options[1])).toBe(true);
    await act(async () => {
      enabled?.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(change).toHaveBeenCalledOnce();
    await act(async () => root.render(render(true)));
    expect(ref.current).toBe(enabled);
    await act(async () => root.render(render(false)));
    expect(ref.current).toBe(enabled);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("does not recreate a select that starts enabled", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const ref = createRef<HTMLSelectElement>();
  try {
    await act(async () => root.render(<NativeSelect ref={ref} />));
    const initial = ref.current;
    await act(async () => root.render(<NativeSelect ref={ref} disabled />));
    await act(async () => root.render(<NativeSelect ref={ref} />));
    expect(ref.current).toBe(initial);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
