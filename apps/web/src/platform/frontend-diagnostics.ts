import { reportFrontendFailure } from "./platform";

type Classification =
  | "type-error"
  | "range-error"
  | "reference-error"
  | "syntax-error"
  | "error"
  | "other";
type Location = "app-source" | "app-bundle" | "unknown";

export type FrontendDiagnostic = {
  classification: Classification;
  location: Location;
  message?: string;
  stack?: string;
  source?: string;
  line?: number;
  column?: number;
};

function classify(error: unknown): Classification {
  if (error instanceof TypeError) return "type-error";
  if (error instanceof RangeError) return "range-error";
  if (error instanceof ReferenceError) return "reference-error";
  if (error instanceof SyntaxError) return "syntax-error";
  if (error instanceof Error) return "error";
  return "other";
}

function locationOf(filename: string): Location {
  if (!filename) return "unknown";
  let url: URL;
  try {
    url = new URL(filename, window.location.href);
  } catch (error) {
    if (error instanceof TypeError) return "unknown";
    throw error;
  }
  if (url.origin !== window.location.origin) return "unknown";
  if (url.pathname.startsWith("/src/")) return "app-source";
  if (url.pathname.startsWith("/assets/")) return "app-bundle";
  return "unknown";
}

function bundleFrame(stack: string): { source: string; line: number; column: number } | undefined {
  for (const frame of stack.split("\n")) {
    const match = frame.match(/((?:https?:\/\/|tauri:\/\/)[^\s()]+):(\d+):(\d+)\)?$/);
    if (!match) continue;
    const [, source, rawLine, rawColumn] = match;
    const line = Number(rawLine);
    const column = Number(rawColumn);
    if (
      locationOf(source) === "app-bundle" &&
      Number.isSafeInteger(line) &&
      line > 0 &&
      line <= 0xffffffff &&
      Number.isSafeInteger(column) &&
      column > 0 &&
      column <= 0xffffffff
    ) {
      return { source, line, column };
    }
  }
  return undefined;
}

export function installFrontendDiagnostics() {
  function report(
    kind: "uncaught-error" | "unhandled-rejection",
    error: unknown,
    filename = "",
    line = 0,
    column = 0,
    eventMessage = "",
  ) {
    if (kind === "unhandled-rejection" && error instanceof Error && error.stack) {
      const frame = bundleFrame(error.stack);
      if (frame) {
        filename = frame.source;
        line = frame.line;
        column = frame.column;
      }
    }
    const location = locationOf(filename);
    const diagnostic: FrontendDiagnostic = { classification: classify(error), location };
    const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
    if (message || eventMessage) diagnostic.message = message || eventMessage;
    if (error instanceof Error && error.stack) diagnostic.stack = error.stack;
    if (filename) diagnostic.source = filename;
    if (Number.isSafeInteger(line) && line > 0 && line <= 0xffffffff) diagnostic.line = line;
    if (Number.isSafeInteger(column) && column > 0 && column <= 0xffffffff)
      diagnostic.column = column;
    void reportFrontendFailure(kind, diagnostic).catch(() => {
      console.error("Cannot report the frontend failure to native logging.");
    });
  }
  window.addEventListener("error", (event) =>
    report("uncaught-error", event.error, event.filename, event.lineno, event.colno, event.message),
  );
  window.addEventListener("unhandledrejection", (event) =>
    report("unhandled-rejection", event.reason),
  );
}
