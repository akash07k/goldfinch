import {
  validatePiSettingsState,
  type PiSettingsRequest,
  type PiSettingsSaveResult,
} from "contracts";
import {
  createProviderDefaultsFiles,
  ProviderDefaultsChangedError,
  ProviderDefaultsFileError,
} from "../provider-defaults-file";
import {
  legacyPiSettingPath,
  piSettingFilePath,
  piSettingPath,
  resolvePiSetting,
} from "./pi-settings-values";
import { samePath } from "../../../sessions/manager";
import type { DefaultsModelContext } from "../../../conversation/models/conversation-models";

type Files = ReturnType<typeof createProviderDefaultsFiles>;
type Snapshot = Awaited<ReturnType<Files["load"]>>;
type Read = (cwd: string | undefined) => Promise<{
  global: Snapshot;
  project: Snapshot | undefined;
  projectPath: string | undefined;
  trust: boolean | null;
  savedTrust: boolean | null;
}>;
type Load = Extract<PiSettingsRequest, { action: "load" }>;
type Save = Extract<PiSettingsRequest, { action: "save" }>;

export function createPiSettings(
  files: Files,
  globalPath: string,
  read: Read,
  projectTrust: (cwd: string | undefined) => {
    trust: boolean | null;
    savedTrust: boolean | null;
  },
) {
  return {
    async load(request: Load, cwd: string | undefined, context?: DefaultsModelContext) {
      const { global, project, projectPath, trust } = await read(cwd);
      return validatePiSettingsState({
        target: request.target,
        field: request.field,
        ...(request.model === undefined ? {} : { model: request.model }),
        globalPath,
        projectPath: projectPath ?? null,
        projectCwd: cwd ?? null,
        projectTrust: trust,
        revisions: { global: global.revision, project: project?.revision ?? null },
        ...resolvePiSetting(
          request.field,
          request.model,
          global,
          project,
          request.target.project?.kind === "selected" && context ? context.projectTrusted : trust,
        ),
      });
    },

    async save(
      request: Save,
      cwd: string | undefined,
      assertSelection: () => void,
      context?: DefaultsModelContext,
    ): Promise<PiSettingsSaveResult> {
      const { global, project, projectPath, trust, savedTrust } = await read(cwd);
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

      const target = request.target.scope === "project" ? project : global;
      const path = request.target.scope === "project" ? projectPath : globalPath;
      if (!target || !path) throw new ProviderDefaultsFileError("A project folder is required.");
      const settingPath = piSettingFilePath(request.field, request.model, target.settings);
      const changes: { path: string[]; value: unknown }[] = [
        { path: settingPath, value: request.value === null ? undefined : request.value },
      ];
      if (request.value === null) {
        const legacy = legacyPiSettingPath(request.field);
        if (legacy) changes.push({ path: legacy, value: undefined });
        if (request.field === "enableSkillCommands") {
          const skills = target.settings.skills;
          if (skills && typeof skills === "object" && !Array.isArray(skills))
            changes.push({ path: ["skills", "enableSkillCommands"], value: undefined });
          changes.push({ path: piSettingPath(request.field), value: undefined });
        }
      }
      await files.savePaths(
        path,
        target.revision,
        changes,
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
          const current = projectTrust(cwd);
          if (current.trust !== trust || current.savedTrust !== savedTrust)
            throw new ProviderDefaultsChangedError();
        },
      );
      if (
        request.target.scope === "project" &&
        request.target.project.kind === "selected" &&
        context &&
        !context.projectTrusted
      )
        return {
          status: "saved",
          application: "future",
          message: "Saved, but this conversation does not trust the project settings.",
        };
      const liveField =
        request.field === "steeringMode" ||
        request.field === "followUpMode" ||
        request.field === "images.blockImages";
      if (request.target.project?.kind === "selected" && context && liveField) {
        try {
          const current = await read(cwd);
          assertSelection();
          context.assertValid();
          const createdProjectSettings =
            request.target.scope === "project" &&
            project?.contents === null &&
            trust === true &&
            current.trust === null &&
            savedTrust === null;
          if (
            current.savedTrust !== savedTrust ||
            (current.trust !== trust && !createdProjectSettings)
          )
            throw new ProviderDefaultsChangedError();
          const values = resolvePiSetting(
            request.field,
            request.model,
            current.global,
            current.project,
            context.projectTrusted,
          );
          const saved = request.target.scope === "global" ? values.global : values.project;
          if (
            !saved ||
            (request.value === null
              ? saved.present
              : !saved.present || saved.invalid || saved.value !== request.value)
          )
            throw new ProviderDefaultsChangedError();
          const value = values.effective?.value;
          let applied = false;
          let message = "";
          if (request.field === "images.blockImages") {
            if (typeof value !== "boolean")
              throw new ProviderDefaultsFileError("The effective image setting is invalid.");
            applied = context.applyImageBlocking?.(value) ?? false;
            message = `Saved. Image blocking is ${value ? "on" : "off"} in the selected conversation.`;
          } else if (request.field === "steeringMode" || request.field === "followUpMode") {
            if (value !== "all" && value !== "one-at-a-time")
              throw new ProviderDefaultsFileError("The effective queue mode is invalid.");
            applied = context.applyQueueMode?.(request.field, value) ?? false;
            const queue = request.field === "steeringMode" ? "steering" : "follow-up";
            message = `Saved. The selected conversation now uses ${value} ${queue} batching.`;
          }
          if (applied)
            return {
              status: "saved",
              application: "applied",
              message,
            };
        } catch {
          return {
            status: "saved",
            application: "failed",
            message:
              "Saved, but application to the selected conversation could not be confirmed. Reopen it to use the setting.",
          };
        }
      }
      if (request.target.project?.kind === "selected")
        return {
          status: "saved",
          application: "reopen",
          message:
            request.target.scope === "project"
              ? "Saved. Reopen this conversation to use the setting; project settings require trust."
              : "Saved. Reopen this conversation to use the setting.",
        };
      return {
        status: "saved",
        application: "future",
        message: "Saved for future conversations. Other open conversations were not changed.",
      };
    },
  };
}
