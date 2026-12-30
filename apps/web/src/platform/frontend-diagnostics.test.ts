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
  const bundleError = new Error("bundle failure");
  bundleError.stack = `Error: bundle failure\n    at unrelated (https://example.test/a.js:3:4)\n    at handler (${window.location.origin}/assets/index.js:12:34)`;
  const bundleRejection = new Event("unhandledrejection");
  Object.defineProperty(bundleRejection, "reason", { value: bundleError });
  window.dispatchEvent(bundleRejection);
  const invalidError = new Error("invalid frames");
  invalidError.stack = `Error: invalid frames\n    at ${window.location.origin}/assets/index.js:0:1\n    at https://example.test/assets/index.js:1:1`;
  const invalidRejection = new Event("unhandledrejection");
  Object.defineProperty(invalidRejection, "reason", { value: invalidError });
  window.dispatchEvent(invalidRejection);
  const webkitError = new Error("alternate stack");
  webkitError.stack = `handler@${window.location.origin}/assets/index.js?x=1:56:78`;
  const webkitRejection = new Event("unhandledrejection");
  Object.defineProperty(webkitRejection, "reason", { value: webkitError });
  window.dispatchEvent(webkitRejection);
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
  expect(invoke).toHaveBeenNthCalledWith(5, "plugin:desktop|action", {
    action: "unhandled-rejection",
    diagnostic: {
      classification: "error",
      location: "app-bundle",
      message: "bundle failure",
      stack: bundleError.stack,
      source: `${window.location.origin}/assets/index.js`,
      line: 12,
      column: 34,
    },
  });
  expect(invoke).toHaveBeenNthCalledWith(6, "plugin:desktop|action", {
    action: "unhandled-rejection",
    diagnostic: {
      classification: "error",
      location: "unknown",
      message: "invalid frames",
      stack: invalidError.stack,
    },
  });
  expect(invoke).toHaveBeenNthCalledWith(7, "plugin:desktop|action", {
    action: "unhandled-rejection",
    diagnostic: {
      classification: "error",
      location: "app-bundle",
      message: "alternate stack",
      stack: webkitError.stack,
      source: `${window.location.origin}/assets/index.js?x=1`,
      line: 56,
      column: 78,
    },
  });
  vi.unstubAllGlobals();
});
