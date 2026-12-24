import type { McpConfigRequest } from "contracts";

type Target = McpConfigRequest["target"];

export function sameTarget(left: Target, right: Target) {
  if (left.scope !== right.scope || left.project?.kind !== right.project?.kind) return false;
  if (!left.project || !right.project) return !left.project && !right.project;
  return left.project.kind === "selected" && right.project.kind === "selected"
    ? left.project.sessionId === right.project.sessionId
    : left.project.kind === "folder" &&
        right.project.kind === "folder" &&
        left.project.cwd === right.project.cwd;
}
