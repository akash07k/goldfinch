import { realpath } from "node:fs/promises";
import { dirname } from "node:path";
import {
  hasTrustRequiringProjectResources,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { projectTrustPath } from "../project-trust";
import { ProjectTrustStore } from "../project-trust-store";

export type ProjectTrustAnswer = boolean | "trust-session" | "deny-session" | "trust-parent";

export async function resolveProjectTrust(
  cwd: string,
  agentDir: string,
  ask: (cwd: string, parent: string | undefined) => Promise<ProjectTrustAnswer | undefined>,
): Promise<boolean | undefined> {
  const store = new ProjectTrustStore(agentDir);
  const saved = store.get(projectTrustPath(cwd));
  if (saved !== null) return saved;
  if (!hasTrustRequiringProjectResources(cwd)) return true;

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
  const defaultTrust = settings.getDefaultProjectTrust();
  if (defaultTrust !== "ask") return defaultTrust === "always";

  const trustPath = await realpath(cwd);
  const parentPath = dirname(trustPath);
  const parent = parentPath === trustPath ? undefined : parentPath;
  const decision = await ask(cwd, parent);
  if (typeof decision === "boolean") {
    store.set(trustPath, decision);
    return decision;
  }
  if (decision === "trust-parent") {
    if (!parent) throw new Error("Cannot trust the parent of a root directory.");
    store.setMany([
      { path: parent, decision: true },
      { path: trustPath, decision: null },
    ]);
    return true;
  }
  if (decision === "trust-session") return true;
  if (decision === "deny-session") return false;
  return undefined;
}
