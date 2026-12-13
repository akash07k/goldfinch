// @vitest-environment happy-dom
import { expect, it, vi } from "vite-plus/test";
import { installFrontendDiagnostics } from "./frontend-diagnostics";

it("reports available frontend error details and event fallbacks", () => {
  const invoke = vi.fn().mockResolvedValue(null);
  vi.stubGlobal("__TAURI__", { core: { invoke } });
  installFrontendDiagnostics();
  const error = new TypeError("fixture failure");
  window.dispatchEvent(
    new ErrorEvent("error", {
      error,
      filename: `${window.location.origin}/src/fixture.ts?detail=value`,
      lineno: 42,
      colno: 7,
    }),
  );
  window.dispatchEvent(
    new ErrorEvent("error", {
      message: "Script error.",
      filename: "https://example.test/fixture.js",
      lineno: 12,
      colno: 3,
    }),
  );
  const rejection = new Event("unhandledrejection");
  Object.defineProperty(rejection, "reason", { value: "fixture rejection" });
  window.dispatchEvent(rejection);
  const objectRejection = new Event("unhandledrejection");
  Object.defineProperty(objectRejection, "reason", { value: { state: "not an error" } });
  window.dispatchEvent(objectRejection);
  expect(invoke).toHaveBeenNthCalledWith(1, "plugin:desktop|action", {
    action: "uncaught-error",
    diagnostic: {
      classification: "type-error",
      location: "app-source",
      message: "fixture failure",
      stack: error.stack,
      source: `${window.location.origin}/src/fixture.ts?detail=value`,
      line: 42,
      column: 7,
    },
  });
  expect(invoke).toHaveBeenNthCalledWith(2, "plugin:desktop|action", {
    action: "uncaught-error",
    diagnostic: {
      classification: "other",
      location: "unknown",
      message: "Script error.",
      source: "https://example.test/fixture.js",
      line: 12,
      column: 3,
    },
  });
  expect(invoke).toHaveBeenNthCalledWith(3, "plugin:desktop|action", {
    action: "unhandled-rejection",
    diagnostic: { classification: "other", location: "unknown", message: "fixture rejection" },
  });
  expect(invoke).toHaveBeenNthCalledWith(4, "plugin:desktop|action", {
    action: "unhandled-rejection",
    diagnostic: { classification: "other", location: "unknown" },
  });
  vi.unstubAllGlobals();
});
