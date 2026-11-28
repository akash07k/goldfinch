// @vitest-environment happy-dom
import { expect, it, vi } from "vite-plus/test";
import { installFrontendDiagnostics } from "./frontend-diagnostics";

it("reports fixed frontend classifications and bounded locations without error content", () => {
  const invoke = vi.fn().mockResolvedValue(null);
  vi.stubGlobal("__TAURI__", { core: { invoke } });
  installFrontendDiagnostics();

  window.dispatchEvent(
    new ErrorEvent("error", {
      error: new TypeError("private message"),
      filename: `${window.location.origin}/src/private-file.ts?secret=token`,
      lineno: 42,
    }),
  );
  window.dispatchEvent(
    new ErrorEvent("error", {
      error: new RangeError("another private message"),
      filename: "https://external.example/private-file.js",
      lineno: 15,
    }),
  );
  const rejection = new Event("unhandledrejection");
  Object.defineProperty(rejection, "reason", { value: "private rejection" });
  window.dispatchEvent(rejection);
  window.dispatchEvent(
    new ErrorEvent("error", {
      error: new ReferenceError("private detail"),
      filename: `${window.location.origin}/assets/main.js`,
      lineno: 1_000_001,
    }),
  );

  expect(invoke).toHaveBeenNthCalledWith(1, "plugin:desktop|action", {
    action: "uncaught-error",
    diagnostic: { classification: "type-error", location: "app-source", line: 42 },
  });
  expect(invoke).toHaveBeenNthCalledWith(2, "plugin:desktop|action", {
    action: "uncaught-error",
    diagnostic: { classification: "range-error", location: "unknown" },
  });
  expect(invoke).toHaveBeenNthCalledWith(3, "plugin:desktop|action", {
    action: "unhandled-rejection",
    diagnostic: { classification: "other", location: "unknown" },
  });
  expect(invoke).toHaveBeenNthCalledWith(4, "plugin:desktop|action", {
    action: "uncaught-error",
    diagnostic: { classification: "reference-error", location: "app-bundle" },
  });
  expect(JSON.stringify(invoke.mock.calls)).not.toMatch(/private|token|external\.example/);
  vi.unstubAllGlobals();
});
