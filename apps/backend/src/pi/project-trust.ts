import { ProjectTrustStore, SettingsManager } from "@earendil-works/pi-coding-agent";

export function isProjectTrusted(cwd: string, agentDir: string, sessionTrust?: boolean): boolean {
  const saved = new ProjectTrustStore(agentDir).get(cwd);
  if (saved === false || sessionTrust === false) return false;
  if (saved === true || sessionTrust === true) return true;

  const settings = SettingsManager.create(cwd, agentDir, { projectTrusted: false });
  const errors = settings.drainErrors();
  if (errors.length)
    throw new Error(
      errors
        .map(
          ({ scope, path, error }) =>
            `Cannot load ${scope} Pi settings${path ? ` (${path})` : ""}: ${error.message}`,
        )
        .join("\n"),
    );
  return settings.getDefaultProjectTrust() === "always";
}
