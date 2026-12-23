import type { AgentSession, ResourceDiagnostic } from "@earendil-works/pi-coding-agent";

export function resourceDiagnostic({ type, message, path }: ResourceDiagnostic) {
  return {
    type: type === "error" ? ("error" as const) : ("warning" as const),
    message: path ? `${message} (${path})` : message,
  };
}

// Shared by startup and reload, so a reload replaces exactly what it re-reads.
export function loaderDiagnostics(loader: AgentSession["resourceLoader"]) {
  const extensions = loader.getExtensions();
  return [
    ...extensions.errors.map(({ path, error }) => ({
      type: "error" as const,
      message: `Cannot load extension "${path}": ${error}`,
    })),
    ...(extensions.warnings ?? []).map(({ path, warning }) => ({
      type: "warning" as const,
      message: `Extension "${path}": ${warning}`,
    })),
    ...[
      ...loader.getSkills().diagnostics,
      ...loader.getPrompts().diagnostics,
      ...loader.getThemes().diagnostics,
    ].map(resourceDiagnostic),
  ];
}
