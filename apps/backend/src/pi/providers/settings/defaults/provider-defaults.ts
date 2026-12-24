import { isAbsolute, join } from "node:path";
import {
  hasTrustRequiringProjectResources,
  type ModelRuntime,
} from "@earendil-works/pi-coding-agent";
import {
  validateProviderDefaultsState,
  type ProviderDefaultsRequest,
  type ProviderDefaultsSaveResult,
} from "contracts";
import {
  createProviderDefaultsFiles,
  ProviderDefaultsChangedError,
  ProviderDefaultsFileError,
} from "../provider-defaults-file";
import { assessDefaultsScope, includeDefaultInScope } from "./provider-defaults-scope";
import { resolveProviderDefaults } from "./provider-defaults-values";
import { createPiSettings } from "../general/pi-settings";
import { samePath } from "../../../sessions/manager";
import { statProjectFolder } from "../../../project-folder";
import { projectTrustPath } from "../../../project-trust";
import { ProjectTrustStore } from "../../../project-trust-store";
import type { DefaultsModelContext } from "../../../conversation/models/conversation-models";

type Target = ProviderDefaultsRequest["target"];
type Save = Extract<ProviderDefaultsRequest, { action: "save" }>;

function completePair(pair: ReturnType<typeof resolveProviderDefaults>["effective"]) {
  return pair?.provider.value && pair.model.value
    ? { provider: pair.provider.value, model: pair.model.value }
    : null;
}

export function createProviderDefaults(runtime: ModelRuntime, agentDir: string) {
  const files = createProviderDefaultsFiles();
  const globalPath = join(agentDir, "settings.json");

  function projectTrust(cwd: string | undefined) {
    if (!cwd) return { trust: null, savedTrust: null };
    const saved = new ProjectTrustStore(agentDir).get(projectTrustPath(cwd));
    return {
      trust: saved === null && !hasTrustRequiringProjectResources(cwd) ? true : saved,
      savedTrust: saved,
    };
  }

  async function read(cwd: string | undefined) {
    if (
      cwd &&
      (!isAbsolute(cwd) ||
        !(
          await statProjectFolder(cwd, (message) => new ProviderDefaultsFileError(message))
        ).isDirectory())
    )
      throw new ProviderDefaultsFileError("The project folder is not an absolute directory.");
    const projectPath = cwd ? join(cwd, ".pi", "settings.json") : undefined;
    const global = await files.load(globalPath);
    const project = projectPath ? await files.load(projectPath) : undefined;
    return { global, project, projectPath, ...projectTrust(cwd) };
  }

  return {
    settings: createPiSettings(files, globalPath, read, projectTrust),
    async load(target: Target, cwd: string | undefined, context?: DefaultsModelContext) {
      const { global, project, projectPath, trust } = await read(cwd);
      const policy = global.settings.defaultProjectTrust;
      const automaticTrustPolicy =
        cwd && trust === null && (policy === "always" || policy === "never") ? policy : null;
      const effectiveTrust =
        automaticTrustPolicy === null ? trust : automaticTrustPolicy === "always";
      const values = resolveProviderDefaults(global.settings, project?.settings, effectiveTrust);
      const trusted = project
        ? resolveProviderDefaults(global.settings, project.settings, true)
        : undefined;
      const untrusted = project
        ? resolveProviderDefaults(global.settings, project.settings, false)
        : undefined;
      const catalog = context?.runtime ?? runtime;
      const available = await catalog.getAvailable();
      const models = catalog.getModels().map((model) => ({
        provider: model.provider,
        id: model.id,
        name: model.name,
        available: available.some(
          (item) => item.provider === model.provider && item.id === model.id,
        ),
      }));
      return validateProviderDefaultsState({
        target,
        globalPath,
        projectPath: projectPath ?? null,
        projectCwd: cwd ?? null,
        projectTrust: trust,
        automaticTrustPolicy,
        modelContext: context
          ? context.projectTrusted
            ? "trusted-conversation"
            : "untrusted-conversation"
          : "setup",
        revisions: { global: global.revision, project: project?.revision ?? null },
        ...values,
        effectiveIfTrusted: trusted?.effective ?? null,
        scopeIfTrusted: trusted?.enabledModels ?? null,
        effectiveScope: await assessDefaultsScope(
          values.enabledModels,
          completePair(values.effective),
          context && effectiveTrust === context.projectTrusted ? context.runtime : undefined,
        ),
        ...(!values.effective && trusted && untrusted
          ? {
              effectiveScopeIfTrusted: await assessDefaultsScope(
                trusted.enabledModels,
                completePair(trusted.effective),
                context?.projectTrusted ? context.runtime : undefined,
              ),
              effectiveScopeIfUntrusted: await assessDefaultsScope(
                untrusted.enabledModels,
                completePair(untrusted.effective),
                context && !context.projectTrusted ? context.runtime : undefined,
              ),
            }
          : {}),
        models,
      });
    },

    async save(
      request: Save,
      cwd: string | undefined,
      assertSelection: () => void,
      context?: DefaultsModelContext,
    ): Promise<ProviderDefaultsSaveResult> {
      const { global, project, projectPath, trust } = await read(cwd);
      if (
        request.revisions.global !== global.revision ||
        request.revisions.project !== (project?.revision ?? null) ||
        request.projectTrust !== trust
      )
        throw new ProviderDefaultsChangedError();
      if (request.target.scope === "project" && (!project || !projectPath))
        throw new ProviderDefaultsFileError("A project folder is required.");
      if (project && samePath(global.resolved, project.resolved))
        throw new ProviderDefaultsFileError(
          "Global and project settings point to the same file. Change the link before editing.",
        );
      if (request.pair && (!request.pair.provider.trim() || !request.pair.model.trim()))
        throw new ProviderDefaultsFileError("Enter both a provider and a model.");

      const relevant = resolveProviderDefaults(
        global.settings,
        request.target.scope === "project" ? project?.settings : undefined,
        true,
      );
      const scope = relevant.enabledModels;
      const scopeRuntime =
        context && (request.target.scope === "global" || context.projectTrusted)
          ? context.runtime
          : undefined;
      let enabledModels: string[] | undefined;
      if (request.pair) {
        const assessment = await assessDefaultsScope(scope, request.pair, scopeRuntime);
        if (request.scopeChoice === "ask" && assessment === "excluded")
          return { status: "scope-confirmation-required" };
        if (
          request.scopeChoice === "ask" &&
          (assessment === "unavailable" || assessment === "invalid" || assessment === "unknown")
        )
          return { status: "scope-unavailable" };
        if (request.scopeChoice === "include") {
          if (assessment !== "excluded" || !scopeRuntime)
            throw new ProviderDefaultsFileError(
              "The enabled-model scope changed. Reload before updating it.",
            );
          enabledModels = await includeDefaultInScope(scope, request.pair, scopeRuntime);
        }
      }

      const path = request.target.scope === "project" ? projectPath : globalPath;
      const revision = request.target.scope === "project" ? project?.revision : global.revision;
      if (!path || !revision) throw new ProviderDefaultsFileError("A project folder is required.");
      await files.save(
        path,
        revision,
        {
          defaultProvider: request.pair?.provider,
          defaultModel: request.pair?.model,
          ...(enabledModels ? { enabledModels } : {}),
        },
        project && projectPath
          ? [
              {
                path: request.target.scope === "project" ? globalPath : projectPath,
                revision: request.target.scope === "project" ? global.revision : project.revision,
              },
            ]
          : [],
        () => {
          assertSelection();
          context?.assertValid();
          if (projectTrust(cwd).trust !== trust) throw new ProviderDefaultsChangedError();
        },
      );
      return { status: "saved" };
    },
  };
}
