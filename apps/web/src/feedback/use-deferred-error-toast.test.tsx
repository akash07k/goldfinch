// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { toastForeground } from "./foreground-toast";
import { useDeferredErrorToast } from "./use-deferred-error-toast";
import { useDeferredToast } from "./use-deferred-toast";

vi.mock("./foreground-toast", () => ({ toastForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function Fixture() {
  const { report, clear } = useDeferredErrorToast();
  return (
    <>
      <button onClick={() => report("First error")}>First</button>
      <button onClick={() => report("Second error")}>Second</button>
      <button onClick={clear}>Clear</button>
    </>
  );
}

it("retains distinct errors until they can be shown and does not repeat them", async () => {
  let foreground = false;
  vi.mocked(toastForeground).mockImplementation(() => foreground);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Fixture />));
    const buttons = container.querySelectorAll("button");
    await act(async () => {
      buttons[0]!.click();
      buttons[0]!.click();
      buttons[1]!.click();
    });

    vi.mocked(toastForeground).mockClear();
    foreground = true;
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(vi.mocked(toastForeground).mock.calls).toEqual([
      ["First error", "error"],
      ["Second error", "error"],
    ]);
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    expect(toastForeground).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.resetAllMocks();
  }
});

it("retains distinct successful actions with current owner descriptions", async () => {
  let foreground = false;
  let owner = "current";
  vi.mocked(toastForeground).mockImplementation(() => foreground);
  function Successes() {
    const { report } = useDeferredToast("success");
    const message = () => `Cleared on ${owner}`;
    return (
      <>
        <button onClick={() => report(message(), message, "one")}>First</button>
        <button onClick={() => report(message(), message, "two")}>Second</button>
      </>
    );
  }
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Successes />));
    const buttons = container.querySelectorAll("button");
    await act(async () => {
      buttons[0]!.click();
      buttons[1]!.click();
    });
    owner = "original";
    foreground = true;
    vi.mocked(toastForeground).mockClear();
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(vi.mocked(toastForeground).mock.calls).toEqual([
      ["Cleared on original", "success"],
      ["Cleared on original", "success"],
    ]);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.resetAllMocks();
  }
});

it("does not present an error that its owner resolved before focus returns", async () => {
  vi.mocked(toastForeground).mockReturnValue(false);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Fixture />));
    const buttons = container.querySelectorAll("button");
    await act(async () => buttons[0]!.click());
    await act(async () => buttons[2]!.click());
    vi.mocked(toastForeground).mockClear();
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(toastForeground).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.resetAllMocks();
  }
});

it("clears one pending error without losing a newer error from another owner", async () => {
  let foreground = false;
  vi.mocked(toastForeground).mockImplementation(() => foreground);
  function KeyedErrors() {
    const { report, clearKey } = useDeferredErrorToast(false);
    return (
      <>
        <button onClick={() => report("First", "First", "one")}>First</button>
        <button onClick={() => report("Second", "Second", "two")}>Second</button>
        <button onClick={() => report("Updated", "Updated", "two")}>Update</button>
        <button onClick={() => clearKey("one")}>Resolve first</button>
      </>
    );
  }
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<KeyedErrors />));
    const buttons = container.querySelectorAll("button");
    await act(async () => {
      buttons[0]!.click();
      buttons[1]!.click();
      buttons[2]!.click();
      buttons[3]!.click();
    });
    vi.mocked(toastForeground).mockClear();
    foreground = true;
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(toastForeground).toHaveBeenCalledExactlyOnceWith("Updated", "error", false);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.resetAllMocks();
  }
});

it("reports an unresolved history error on focus without recording it", async () => {
  let foreground = false;
  vi.mocked(toastForeground).mockImplementation(() => foreground);
  function HistoryError() {
    const { report, clear } = useDeferredErrorToast(false);
    return (
      <>
        <button onClick={() => report("History unavailable")}>Report</button>
        <button onClick={clear}>Clear</button>
      </>
    );
  }
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<HistoryError />));
    const buttons = container.querySelectorAll("button");
    await act(async () => buttons[0]!.click());
    foreground = true;
    vi.mocked(toastForeground).mockClear();
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(toastForeground).toHaveBeenCalledExactlyOnceWith("History unavailable", "error", false);
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    expect(toastForeground).toHaveBeenCalledTimes(1);
    foreground = false;
    await act(async () => buttons[0]!.click());
    await act(async () => buttons[1]!.click());
    foreground = true;
    vi.mocked(toastForeground).mockClear();
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(toastForeground).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.resetAllMocks();
  }
});

it("keeps distinct errors with the same label and resolves each label on delivery", async () => {
  let name = "Same";
  let foreground = false;
  vi.mocked(toastForeground).mockImplementation(() => foreground);
  function NamedErrors() {
    const { report } = useDeferredErrorToast();
    return (
      <>
        <button onClick={() => report("Failure", () => `Failure: ${name}`, "one")}>First</button>
        <button onClick={() => report("Failure", () => `Failure: ${name}`, "two")}>Second</button>
      </>
    );
  }
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<NamedErrors />));
    const buttons = container.querySelectorAll("button");
    await act(async () => {
      buttons[0]!.click();
      buttons[0]!.click();
      buttons[1]!.click();
    });
    name = "Renamed";
    foreground = true;
    vi.mocked(toastForeground).mockClear();
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(vi.mocked(toastForeground).mock.calls).toEqual([
      ["Failure: Renamed", "error"],
      ["Failure: Renamed", "error"],
    ]);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.resetAllMocks();
  }
});
