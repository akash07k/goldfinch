// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vite-plus/test";
import html from "../../../desktop/src-tauri/bootstrap/bootstrap.html?raw";

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = "";
  delete (window as Window & { __TAURI__?: unknown }).__TAURI__;
  Reflect.deleteProperty(document, "ariaNotify");
  vi.restoreAllMocks();
});

it("offers force quit only on the shutdown recovery screen", async () => {
  vi.useFakeTimers();
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const notify = vi.fn();
  Object.defineProperty(document, "ariaNotify", { configurable: true, value: notify });
  document.body.innerHTML = html.match(/<body>([\s\S]*)<\/body>/)?.[1] ?? "";
  let phase = "shutdown-error";
  const invoke = vi.fn(async (command: string) => {
    if (command === "bootstrap_snapshot") {
      return {
        phase,
        message: "The backend is still shutting down.",
        retryAllowed: false,
        logsPath: "C:\\logs",
        settingsPath: null,
      };
    }
    if (command === "bootstrap_open_logs") throw new Error("Cannot open logs.");
    return null;
  });
  Object.defineProperty(window, "__TAURI__", { configurable: true, value: { core: { invoke } } });
  // The standalone bootstrap script is not a TypeScript module.
  // @ts-expect-error No declaration exists for this script.
  await import("../../../desktop/src-tauri/bootstrap/startup.js");
  await vi.waitFor(() => {
    expect(document.getElementById("heading")?.textContent).toBe("Goldfinch could not quit");
  });
  const force = document.getElementById("force-quit") as HTMLButtonElement;
  expect(force.hidden).toBe(false);
  expect(document.querySelector("#details")?.getAttribute("role")).toBeNull();
  const toast = document.getElementById("startup-toast")!;
  expect(toast.hidden).toBe(false);
  expect(toast.textContent).toContain("The backend is still shutting down.");
  (document.getElementById("logs") as HTMLButtonElement).click();
  await vi.waitFor(() => expect(toast.textContent).toContain("Cannot open logs."));
  const dismiss = document.getElementById("dismiss-toast") as HTMLButtonElement;
  dismiss.focus();
  dismiss.click();
  expect(toast.hidden).toBe(true);
  expect(document.activeElement).toBe(document.getElementById("heading"));
  await vi.advanceTimersByTimeAsync(250);
  expect(toast.hidden).toBe(true);
  force.focus();
  force.click();
  expect(invoke).toHaveBeenCalledWith("bootstrap_force_quit");
  expect(document.activeElement).toBe(document.getElementById("heading"));
  const again = document.getElementById("retry-quit") as HTMLButtonElement;
  again.focus();
  again.click();
  expect(document.activeElement).toBe(document.getElementById("heading"));
  phase = "stopping";
  await vi.advanceTimersByTimeAsync(250);
  expect(document.getElementById("actions")?.hidden).toBe(true);
  expect(notify).toHaveBeenCalledWith("Waiting for the backend to stop.");
});
