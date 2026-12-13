import type { ResourceDiagnostic } from "@earendil-works/pi-coding-agent";

export function resourceDiagnostic({ type, message, path }: ResourceDiagnostic) {
  return {
    type: type === "error" ? ("error" as const) : ("warning" as const),
    message: path ? `${message} (${path})` : message,
  };
}
