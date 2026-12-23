import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { replaceFile } from "../../storage/atomic-file";
import {
  editJsonDocument,
  hasDuplicateJsonKeys,
  JsonEntryMissingError,
  type JsonEdit,
} from "../../storage/json-document";
import { readVersionedFile } from "../../storage/versioned-file";
import { McpConfigError, validateMcpConfigs } from "./mcp-config-validation";

type Paths = { personal: string; project?: string };
type Revisions = { personal: string; project?: string };

export class McpConfigChangedError extends Error {
  constructor() {
    super("MCP configuration changed outside this editor. Reload before saving.");
  }
}

export class McpConfigBusyError extends Error {
  constructor() {
    super("Another MCP configuration change is in progress.");
  }
}

function parse(path: string, file: Awaited<ReturnType<typeof readVersionedFile>>) {
  let config: unknown;
  try {
    config = file.contents === null ? {} : JSON.parse(file.contents.replace(/^\uFEFF/u, ""));
  } catch {
    throw new McpConfigError(`${path}: MCP configuration contains invalid JSON.`);
  }
  if (file.contents !== null && hasDuplicateJsonKeys(file.contents))
    throw new McpConfigError(`${path}: MCP configuration contains duplicate keys.`);
  return { ...file, config };
}

// The personal file is checked alone first, so a later failure belongs to the project file.
function validate(paths: Paths, personal: unknown, project: unknown) {
  let path = paths.personal;
  try {
    validateMcpConfigs(personal);
    if (project === undefined) return;
    path = paths.project!;
    validateMcpConfigs(personal, project);
  } catch (error) {
    if (error instanceof McpConfigError) throw new McpConfigError(`${path}: ${error.message}`);
    throw error;
  }
}

export function createMcpConfigFiles() {
  let busy = false;

  async function load(paths: Paths) {
    const personal = parse(paths.personal, await readVersionedFile(paths.personal));
    const project = paths.project
      ? parse(paths.project, await readVersionedFile(paths.project))
      : undefined;
    validate(paths, personal.config, project?.config);
    return { personal, project };
  }

  async function save(options: {
    paths: Paths;
    revisions: Revisions;
    scope: "personal" | "project";
    changes: JsonEdit[];
    assertCurrent?: () => void;
  }): Promise<void> {
    if (busy) throw new McpConfigBusyError();
    busy = true;
    try {
      if (options.scope === "project" && !options.paths.project)
        throw new McpConfigError("A project configuration path is required.");
      if (
        !options.changes.length ||
        options.changes.some(
          ({ path }) => path.length < 2 || path[0] !== "mcpServers" || typeof path[1] !== "string",
        )
      )
        throw new McpConfigError("Invalid MCP configuration change.");
      const personalFile = await readVersionedFile(options.paths.personal);
      const projectFile = options.paths.project
        ? await readVersionedFile(options.paths.project)
        : undefined;
      if (
        personalFile.revision !== options.revisions.personal ||
        projectFile?.revision !== options.revisions.project
      )
        throw new McpConfigChangedError();
      const current = {
        personal: parse(options.paths.personal, personalFile),
        project: projectFile ? parse(options.paths.project!, projectFile) : undefined,
      };
      validate(options.paths, current.personal.config, current.project?.config);
      const target = options.scope === "personal" ? current.personal : current.project;
      if (!target) throw new McpConfigError("Project configuration is unavailable.");
      let contents: string;
      try {
        contents = editJsonDocument(target.contents ?? "{}\n", options.changes);
      } catch (error) {
        if (error instanceof JsonEntryMissingError)
          throw new McpConfigError("The requested MCP configuration entry does not exist.");
        throw error;
      }
      const updated: unknown = JSON.parse(contents.replace(/^\uFEFF/u, ""));
      validate(
        options.paths,
        options.scope === "personal" ? updated : current.personal.config,
        options.scope === "project" ? updated : current.project?.config,
      );
      await mkdir(dirname(target.resolved), { recursive: true });
      await replaceFile(target.resolved, contents, {
        async beforeReplace() {
          options.assertCurrent?.();
          const latestPersonal = await readVersionedFile(options.paths.personal);
          const latestProject = options.paths.project
            ? await readVersionedFile(options.paths.project)
            : undefined;
          if (
            latestPersonal.revision !== options.revisions.personal ||
            latestProject?.revision !== options.revisions.project
          )
            throw new McpConfigChangedError();
          options.assertCurrent?.();
        },
      });
    } finally {
      busy = false;
    }
  }

  return { load, save };
}
