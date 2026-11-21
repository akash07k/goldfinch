import { SettingsManager } from "@earendil-works/pi-coding-agent";
import {
  isPiSettingsValue,
  type PiSettingsField,
  type PiSettingsState,
  type PiSettingsValue,
} from "contracts";
import { containsSettingsPath, ProviderDefaultsFileError } from "../provider-defaults-file";

type Snapshot = { settings: Record<string, unknown>; contents: string | null };
type Slot = PiSettingsState["global"];
type Effective = NonNullable<PiSettingsState["effective"]>;

export function piSettingPath(field: PiSettingsField, model?: string): string[] {
  if (field.startsWith("compaction.model.")) {
    if (!model) throw new ProviderDefaultsFileError("A model is required for this setting.");
    return ["compaction", "modelOverrides", model, field.slice("compaction.model.".length)];
  }
  if (field === "modelThinkingLevels") {
    if (!model) throw new ProviderDefaultsFileError("A model is required for this setting.");
    return [field, model];
  }
  return field.split(".");
}

export function piSettingFilePath(
  field: PiSettingsField,
  model: string | undefined,
  settings: Record<string, unknown>,
): string[] {
  const skills = settings.skills;
  const legacySkills = !!skills && typeof skills === "object" && !Array.isArray(skills);
  if (legacySkills && field === "skills") return ["skills", "customDirectories"];
  if (legacySkills && field === "enableSkillCommands" && !Object.hasOwn(settings, field))
    return ["skills", "enableSkillCommands"];
  return piSettingPath(field, model);
}

export function legacyPiSettingPath(field: PiSettingsField): string[] | undefined {
  if (field === "steeringMode") return ["queueMode"];
  if (field === "transport") return ["websockets"];
  if (field === "retry.provider.maxRetryDelayMs") return ["retry", "maxDelayMs"];
  return undefined;
}

function readPath(settings: unknown, path: string[]) {
  let value = settings;
  for (const key of path) {
    if (value === undefined) return undefined;
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw new ProviderDefaultsFileError("A Pi setting parent must be an object. Fix the file.");
    value = Object.hasOwn(value, key) ? Reflect.get(value, key) : undefined;
  }
  return value;
}

function slot(field: PiSettingsField, value: unknown): Slot {
  if (value === undefined) return { present: false, invalid: false, value: null };
  if (!isPiSettingsValue(field, value)) return { present: true, invalid: true, value: null };
  return { present: true, invalid: false, value };
}

function rawSlot(field: PiSettingsField, snapshot: Snapshot, path: string[]): Slot {
  if (containsSettingsPath(snapshot.contents, path))
    return slot(field, readPath(snapshot.settings, path));
  const legacy = legacyPiSettingPath(field);
  if (legacy && containsSettingsPath(snapshot.contents, legacy)) {
    const normalized = SettingsManager.inMemory(snapshot.settings).getGlobalSettings();
    const value = slot(field, readPath(normalized, path));
    return value.present ? value : { present: true, invalid: true, value: null };
  }
  return { present: false, invalid: false, value: null };
}

function hasLegacyValue(field: PiSettingsField, settings: Record<string, unknown>) {
  const legacy = legacyPiSettingPath(field);
  if (legacy) return readPath(settings, legacy) !== undefined;
  if (field === "skills" || field === "enableSkillCommands") {
    const skills = settings.skills;
    return !!skills && typeof skills === "object" && !Array.isArray(skills);
  }
  return false;
}

function fallback(manager: SettingsManager, field: PiSettingsField): PiSettingsValue | null {
  switch (field) {
    case "compaction.enabled":
      return manager.getCompactionEnabled();
    case "compaction.reserveTokens":
    case "compaction.model.reserveTokens":
      return manager.getCompactionReserveTokens();
    case "compaction.keepRecentTokens":
    case "compaction.model.keepRecentTokens":
      return manager.getCompactionKeepRecentTokens();
    case "steeringMode":
      return manager.getSteeringMode();
    case "followUpMode":
      return manager.getFollowUpMode();
    case "transport":
      return manager.getTransport();
    case "cacheWarming":
      return manager.getCacheWarmingMode();
    case "images.autoResize":
      return manager.getImageAutoResize();
    case "images.blockImages":
      return manager.getBlockImages();
    case "retry.enabled":
      return manager.getRetrySettings().enabled;
    case "retry.maxRetries":
      return manager.getRetrySettings().maxRetries;
    case "retry.baseDelayMs":
      return manager.getRetrySettings().baseDelayMs;
    case "retry.maxAgentDelayMs":
      return manager.getRetrySettings().maxAgentDelayMs;
    case "retry.provider.maxRetryDelayMs":
      return manager.getProviderRetrySettings().maxRetryDelayMs;
    case "httpIdleTimeoutMs":
      return manager.getHttpIdleTimeoutMs();
    case "branchSummary.reserveTokens":
      return manager.getBranchSummarySettings().reserveTokens;
    case "enableSkillCommands":
      return manager.getEnableSkillCommands();
    case "defaultThinkingLevel":
    case "modelThinkingLevels":
      return "medium";
    case "codemode.mode":
      // Pi 1.7 does not expose its codemode defaults through SettingsManager.
      return "on";
    case "codemode.inlineBudget":
      return 3000;
    default:
      return null;
  }
}

function managerFor(global: Snapshot, project: Snapshot | undefined, trusted: boolean) {
  const manager = SettingsManager.fromStorage(
    {
      withLock(scope, callback) {
        callback((scope === "global" ? global.contents : project?.contents) ?? undefined);
      },
    },
    { projectTrusted: trusted },
  );
  if (manager.drainErrors().length)
    throw new ProviderDefaultsFileError("Pi could not read the settings. Fix the settings files.");
  return manager;
}

export function resolvePiSetting(
  field: PiSettingsField,
  model: string | undefined,
  global: Snapshot,
  project: Snapshot | undefined,
  trusted: boolean | null,
): Pick<PiSettingsState, "global" | "project" | "effective"> {
  const path = piSettingPath(field, model);
  const globalSlot = rawSlot(field, global, piSettingFilePath(field, model, global.settings));
  const projectSlot = project
    ? rawSlot(field, project, piSettingFilePath(field, model, project.settings))
    : null;
  if (project && trusted === null && field !== "cacheWarming")
    return { global: globalSlot, project: projectSlot, effective: null };

  const manager = managerFor(global, project, trusted === true);
  const globalSettings = manager.getGlobalSettings();
  const projectSettings = manager.getProjectSettings();
  const globalValue = slot(field, readPath(globalSettings, path));
  const projectValue =
    project && trusted && field !== "cacheWarming"
      ? slot(field, readPath(projectSettings, path))
      : null;
  const inherited = projectValue?.present ? projectValue : globalValue;
  let source: Effective["source"] = projectValue?.present
    ? "project"
    : globalValue.present
      ? "global"
      : "built-in";

  if (inherited.invalid) return { global: globalSlot, project: projectSlot, effective: null };
  let value = inherited.value;
  let explanation: string | undefined;

  if (field === "defaultTools") {
    const projectTools = projectValue?.value;
    if (
      projectValue?.present &&
      Array.isArray(projectTools) &&
      projectTools.every((entry) => entry.startsWith("+") || entry.startsWith("-"))
    )
      source = "combined";
    // Pi does not export its default tool names through its public SDK.
    value = manager.getDefaultTools() ?? ["read", "bash", "edit", "write"];
  } else if (field === "extensions" || field === "skills" || field === "prompts") {
    source = "combined";
    value = null;
    explanation =
      "Pi combines global and trusted project resources with package inclusions and exclusions when resources load.";
  } else if (!inherited.present && field.startsWith("compaction.model.")) {
    const ordinary =
      field === "compaction.model.reserveTokens"
        ? "compaction.reserveTokens"
        : "compaction.keepRecentTokens";
    const ordinaryProject = trusted
      ? slot(ordinary, readPath(projectSettings, piSettingPath(ordinary)))
      : null;
    const ordinaryGlobal = slot(ordinary, readPath(globalSettings, piSettingPath(ordinary)));
    const ordinaryValue = ordinaryProject?.present ? ordinaryProject : ordinaryGlobal;
    if (ordinaryValue.invalid) return { global: globalSlot, project: projectSlot, effective: null };
    source = ordinaryProject?.present ? "project" : ordinaryGlobal.present ? "global" : "built-in";
    value = ordinaryValue.present ? ordinaryValue.value : fallback(manager, field);
    explanation = "Falls back independently to the ordinary compaction limit.";
  } else if (!inherited.present && field === "modelThinkingLevels") {
    const ordinaryProject = trusted
      ? slot("defaultThinkingLevel", readPath(projectSettings, ["defaultThinkingLevel"]))
      : null;
    const ordinaryGlobal = slot(
      "defaultThinkingLevel",
      readPath(globalSettings, ["defaultThinkingLevel"]),
    );
    const ordinaryValue = ordinaryProject?.present ? ordinaryProject : ordinaryGlobal;
    if (ordinaryValue.invalid) return { global: globalSlot, project: projectSlot, effective: null };
    source = ordinaryProject?.present ? "project" : ordinaryGlobal.present ? "global" : "built-in";
    value = ordinaryValue.present ? ordinaryValue.value : fallback(manager, field);
    explanation =
      "The default is used for a new session; resumed sessions may restore their saved level.";
  } else if (!inherited.present && field === "retry.provider.timeoutMs") {
    const httpProject = trusted
      ? slot("httpIdleTimeoutMs", readPath(projectSettings, ["httpIdleTimeoutMs"]))
      : null;
    const httpGlobal = slot("httpIdleTimeoutMs", readPath(globalSettings, ["httpIdleTimeoutMs"]));
    const http = httpProject?.present ? httpProject : httpGlobal;
    if (http.invalid) return { global: globalSlot, project: projectSlot, effective: null };
    source = httpProject?.present ? "project" : httpGlobal.present ? "global" : "built-in";
    const timeout = manager.getHttpIdleTimeoutMs();
    value = timeout === 0 ? 2147483647 : timeout;
    explanation = "Without a provider timeout Pi uses the HTTP idle timeout for provider requests.";
  } else if (!inherited.present) {
    value = fallback(manager, field);
    if (value === null) explanation = "Pi or the selected provider determines the default.";
  }

  if (field === "defaultThinkingLevel" || field === "modelThinkingLevels") {
    explanation ??=
      "The default is used for a new session; resumed sessions may restore their saved level.";
  }

  if (
    hasLegacyValue(field, global.settings) ||
    (project && hasLegacyValue(field, project.settings)) ||
    (globalValue.present && (!globalSlot.present || globalSlot.invalid)) ||
    (projectValue?.present && (!projectSlot?.present || projectSlot.invalid))
  ) {
    explanation = [
      explanation,
      "Pi also reads a legacy setting here; clearing removes that legacy value in the selected target.",
    ]
      .filter(Boolean)
      .join(" ");
  }

  return {
    global: globalSlot,
    project: projectSlot,
    effective: { source, value, ...(explanation ? { explanation } : {}) },
  };
}
