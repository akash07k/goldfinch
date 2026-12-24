import { realpathSync } from "node:fs";
import { SettingsManager } from "@earendil-works/pi-coding-agent";
import { ProjectTrustStore } from "./project-trust-store";

export function projectTrustPath(cwd: string): string {
  return process.platform === "win32" ? realpathSync.native(cwd) : cwd;
}

export function piSettingsLoadError(errors: ReturnType<SettingsManager["drainErrors"]>) {
  return new Error(
    errors
      .map(
        ({ scope, path, error }) =>
          `Cannot load ${scope} Pi settings${path ? ` (${path})` : ""}: ${error.message}`,
      )
      .join("\n"),
  );
}

export function isProjectTrusted(cwd: string, agentDir: string, sessionTrust?: boolean): boolean {
  const saved = new ProjectTrustStore(agentDir).get(projectTrustPath(cwd));
  if (saved === false || sessionTrust === false) return false;
  if (saved === true || sessionTrust === true) return true;

  const settings = SettingsManager.create(cwd, agentDir, { projectTrusted: false });
  const errors = settings.drainErrors();
  if (errors.length) throw piSettingsLoadError(errors);
  return settings.getDefaultProjectTrust() === "always";
}
