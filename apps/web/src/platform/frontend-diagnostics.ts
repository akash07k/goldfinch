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
  line?: number;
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

export function installFrontendDiagnostics() {
  function report(
    kind: "uncaught-error" | "unhandled-rejection",
    error: unknown,
    filename = "",
    line = 0,
  ) {
    const location = locationOf(filename);
    const diagnostic: FrontendDiagnostic = { classification: classify(error), location };
    if (location !== "unknown" && Number.isSafeInteger(line) && line > 0 && line <= 1_000_000)
      diagnostic.line = line;
    void reportFrontendFailure(kind, diagnostic).catch(() => {
      console.error("Cannot report the frontend failure to native logging.");
    });
  }
  window.addEventListener("error", (event) =>
    report("uncaught-error", event.error, event.filename, event.lineno),
  );
  window.addEventListener("unhandledrejection", (event) =>
    report("unhandled-rejection", event.reason),
  );
}
