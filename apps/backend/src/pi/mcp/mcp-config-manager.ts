import { isAbsolute, join } from "node:path";
import { validateMcpConfigState, type McpConfigRequest } from "contracts";
import { createMcpConfigFiles, McpConfigChangedError } from "./mcp-config-files";
import { McpConfigError } from "./mcp-config-validation";
import { statProjectFolder } from "../project-folder";
import { isProjectTrusted } from "../project-trust";

type Target = McpConfigRequest["target"];
type Save = Extract<McpConfigRequest, { action: "save" }>;

export function createMcpConfigManager(agentDir: string) {
  const files = createMcpConfigFiles();
  const personal = join(agentDir, "mcp.json");

  async function resolveProject(cwd: string | undefined, sessionTrust: () => boolean | undefined) {
    if (!cwd) return { project: undefined, trusted: null };
    if (
      !isAbsolute(cwd) ||
      !(await statProjectFolder(cwd, (message) => new McpConfigError(message))).isDirectory()
    )
      throw new McpConfigError("The project folder is not an absolute directory.");
    return {
      project: join(cwd, ".pi", "mcp.json"),
      trusted: isProjectTrusted(cwd, agentDir, sessionTrust()),
    };
  }

  async function load(
    target: Target,
    cwd: string | undefined,
    sessionTrust: () => boolean | undefined,
    assertSelection: () => void,
  ) {
    const { project, trusted } = await resolveProject(cwd, sessionTrust);
    const docs = await files.load({ personal, project: trusted ? project : undefined });
    assertSelection();
    if (cwd && isProjectTrusted(cwd, agentDir, sessionTrust()) !== trusted)
      throw new McpConfigChangedError();
    return validateMcpConfigState({
      target,
      personalPath: personal,
      projectPath: project ?? null,
      projectTrusted: trusted,
      revisions: { personal: docs.personal.revision, project: docs.project?.revision ?? null },
      personal: docs.personal.config,
      project: docs.project?.config ?? null,
    });
  }

  async function save(
    request: Save,
    cwd: string | undefined,
    sessionTrust: () => boolean | undefined,
    assertSelection: () => void,
  ) {
    const { project, trusted } = await resolveProject(cwd, sessionTrust);
    const assertCurrent = () => {
      assertSelection();
      if (
        trusted !== request.projectTrusted ||
        (cwd && isProjectTrusted(cwd, agentDir, sessionTrust()) !== trusted)
      )
        throw new McpConfigChangedError();
    };
    assertCurrent();
    if (request.target.scope === "project" && !trusted)
      throw new McpConfigError("Trust this project before editing its MCP configuration.");
    await files.save({
      paths: { personal, project: trusted ? project : undefined },
      revisions: {
        personal: request.revisions.personal,
        project: request.revisions.project ?? undefined,
      },
      scope: request.target.scope === "global" ? "personal" : "project",
      changes: request.changes.map((change) => ({
        path: ["mcpServers", change.server, ...change.path],
        value: change.action === "set" ? change.value : undefined,
      })),
      assertCurrent,
    });
  }

  return { load, save };
}
