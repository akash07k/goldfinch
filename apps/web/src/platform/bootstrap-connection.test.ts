// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vite-plus/test";
import html from "../../../desktop/src-tauri/bootstrap/bootstrap.html?raw";

afterEach(() => {
  vi.useRealTimers();
  localStorage.removeItem("goldfinch.desktop.connection");
  document.body.innerHTML = "";
  delete (window as Window & { __TAURI__?: unknown }).__TAURI__;
  Reflect.deleteProperty(document, "ariaNotify");
  vi.restoreAllMocks();
  vi.resetModules();
});

it.each(["{", "null"])(
  "offers an explicit local reset for invalid stored choice %s",
  async (saved) => {
    vi.useFakeTimers();
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const notify = vi.fn();
    Object.defineProperty(document, "ariaNotify", { configurable: true, value: notify });
    document.body.innerHTML = html.match(/<body>([\s\S]*)<\/body>/)?.[1] ?? "";
    localStorage.setItem("goldfinch.desktop.connection", saved);
    const invoke = vi.fn(async (command: string) =>
      command === "bootstrap_snapshot" ? { phase: "starting" } : null,
    );
    Object.defineProperty(window, "__TAURI__", { configurable: true, value: { core: { invoke } } });
    // @ts-expect-error The native bootstrap is an independent script.
    await import("../../../desktop/src-tauri/bootstrap/startup.js");
    const retry = document.getElementById("retry") as HTMLButtonElement;
    expect(retry.textContent).toBe("Use local backend instead");
    expect(invoke).not.toHaveBeenCalledWith("bootstrap_initialize", expect.anything());
    expect(notify).toHaveBeenCalled();
    retry.click();
    await vi.waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("bootstrap_initialize", { connection: null }),
    );
    expect(localStorage.getItem("goldfinch.desktop.connection")).toBeNull();
  },
);

it("keeps logs available and reports a repeated startup failure once", async () => {
  vi.useFakeTimers();
  document.body.innerHTML = html.match(/<body>([\s\S]*)<\/body>/)?.[1] ?? "";
  const invoke = vi.fn(async (command: string) => {
    if (command === "bootstrap_snapshot") return { phase: "ready", endpoint: "http://local" };
    if (command === "bootstrap_open_frontend") throw new Error("The frontend is missing");
    return null;
  });
  Object.defineProperty(window, "__TAURI__", { configurable: true, value: { core: { invoke } } });
  // @ts-expect-error The native bootstrap is an independent script.
  await import("../../../desktop/src-tauri/bootstrap/startup.js");
  const toast = document.getElementById("startup-toast")!;
  await vi.waitFor(() => expect(toast.hidden).toBe(false));
  expect(document.getElementById("actions")!.hidden).toBe(false);
  expect(document.getElementById("retry")!.hidden).toBe(true);
  expect((document.getElementById("logs") as HTMLButtonElement).disabled).toBe(false);

  document.getElementById("dismiss-toast")!.click();
  const attempts = invoke.mock.calls.filter(([command]) => command === "bootstrap_snapshot");
  await vi.advanceTimersByTimeAsync(4000);
  expect(
    invoke.mock.calls.filter(([command]) => command === "bootstrap_snapshot").length,
  ).toBeGreaterThan(attempts.length);
  expect(toast.hidden).toBe(true);
});

it("passes the remembered remote choice to native startup", async () => {
  vi.useFakeTimers();
  document.body.innerHTML = html.match(/<body>([\s\S]*)<\/body>/)?.[1] ?? "";
  const connection = { mode: "remote", endpoint: "https://example.test" };
  localStorage.setItem(
    "goldfinch.desktop.connection",
    JSON.stringify({
      ...connection,
      connections: [{ name: "Home", endpoint: "https://example.test" }],
    }),
  );
  const invoke = vi.fn(async (command: string) =>
    command === "bootstrap_snapshot" ? { phase: "starting" } : null,
  );
  Object.defineProperty(window, "__TAURI__", { configurable: true, value: { core: { invoke } } });
  // @ts-expect-error The native bootstrap is an independent script.
  await import("../../../desktop/src-tauri/bootstrap/startup.js");
  await vi.waitFor(() =>
    expect(invoke).toHaveBeenCalledWith("bootstrap_initialize", { connection }),
  );
  expect(invoke.mock.contexts.every((receiver) => receiver === undefined)).toBe(true);
});

it("keeps local startup failures in the normal recovery flow", async () => {
  vi.useFakeTimers();
  document.body.innerHTML = html.match(/<body>([\s\S]*)<\/body>/)?.[1] ?? "";
  localStorage.setItem("goldfinch.desktop.connection", JSON.stringify({ mode: "local" }));
  const invoke = vi.fn(async (command: string) => {
    if (command === "bootstrap_initialize") throw new Error("Cannot start backend");
    if (command === "bootstrap_snapshot") {
      return { phase: "error", message: "Cannot start backend", retryAllowed: true };
    }
    return null;
  });
  Object.defineProperty(window, "__TAURI__", { configurable: true, value: { core: { invoke } } });
  // @ts-expect-error The native bootstrap is an independent script.
  await import("../../../desktop/src-tauri/bootstrap/startup.js");
  await vi.waitFor(() =>
    expect(document.getElementById("heading")?.textContent).toBe("Goldfinch needs attention"),
  );
  expect(document.getElementById("retry")?.textContent).toBe("Retry or restart backend");

  invoke.mockImplementation(async (command: string) => {
    if (command === "bootstrap_retry") throw new Error("Wait for session deletion");
    return { phase: "error", message: "Cannot start backend", retryAllowed: true };
  });
  document.getElementById("retry")!.click();
  await vi.advanceTimersByTimeAsync(500);
  expect(document.getElementById("toast-message")?.textContent).toContain(
    "Wait for session deletion",
  );
});
