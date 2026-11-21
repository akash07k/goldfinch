type Settings = Record<string, unknown>;
type Source = "global" | "project" | "none";
type Value<T> = { value: T | null; source: Source; invalid: boolean };
type Pair = { provider: Value<string>; model: Value<string> };

function choose<T>(
  global: Settings,
  project: Settings | undefined,
  key: string,
  valid: (value: unknown) => value is T,
): Value<T> {
  const source = project && Object.hasOwn(project, key) ? "project" : "global";
  const settings = source === "project" ? project : global;
  if (!settings || !Object.hasOwn(settings, key))
    return { value: null, source: "none", invalid: false };
  const value = settings[key];
  return valid(value) ? { value, source, invalid: false } : { value: null, source, invalid: true };
}

function pair(global: Settings, project?: Settings): Pair {
  const text = (value: unknown): value is string => typeof value === "string" && value.length > 0;
  return {
    provider: choose(global, project, "defaultProvider", text),
    model: choose(global, project, "defaultModel", text),
  };
}

export function resolveProviderDefaults(
  global: Settings,
  project: Settings | undefined,
  projectTrusted: boolean | null,
) {
  const projectSettings = projectTrusted ? project : undefined;
  const patterns = (value: unknown): value is string[] =>
    Array.isArray(value) && value.every((item) => typeof item === "string");
  return {
    global: pair(global),
    project: project ? pair({}, project) : null,
    effective: project && projectTrusted === null ? null : pair(global, projectSettings),
    enabledModels:
      project && projectTrusted === null
        ? null
        : choose(global, projectSettings, "enabledModels", patterns),
  };
}
