import { isAbsolute } from "node:path";
import { DefaultPackageManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { statProjectFolder } from "../project-folder";
import { isProjectTrusted } from "../project-trust";

export async function createPackageContext(agentDir: string, cwd?: string, sessionTrust?: boolean) {
  if (
    cwd &&
    (!isAbsolute(cwd) ||
      !(await statProjectFolder(cwd, (message) => new Error(message))).isDirectory())
  )
    throw new Error("The project folder must be an absolute directory.");
  const projectTrusted = cwd ? isProjectTrusted(cwd, agentDir, sessionTrust) : null;
  const settings = SettingsManager.create(cwd ?? agentDir, agentDir, {
    projectTrusted: projectTrusted === true,
  });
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
  const manager = new DefaultPackageManager({
    cwd: cwd ?? agentDir,
    agentDir,
    settingsManager: settings,
    commandOutput: "capture",
  });
  return { manager, settings, projectTrusted };
}
