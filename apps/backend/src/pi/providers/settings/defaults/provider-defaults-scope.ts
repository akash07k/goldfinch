import {
  resolveModelScopeWithDiagnostics,
  type ModelRuntime,
} from "@earendil-works/pi-coding-agent";
import type { ProviderDefaultsState } from "contracts";
import { ProviderDefaultsFileError } from "../provider-defaults-file";

type Scope = ProviderDefaultsState["enabledModels"];
type Pair = { provider: string; model: string };
type Assessment = ProviderDefaultsState["effectiveScope"];

export async function assessDefaultsScope(
  scope: Scope,
  pair: Pair | null,
  runtime: ModelRuntime | undefined,
): Promise<Assessment> {
  if (!scope) return "unknown";
  if (scope.invalid) return "invalid";
  if (!scope.value?.length) return "unrestricted";
  if (!pair || !runtime) return "unknown";
  const available = await runtime.getAvailable();
  if (!available.some((model) => model.provider === pair.provider && model.id === pair.model))
    return "unavailable";
  const resolved = await resolveModelScopeWithDiagnostics(scope.value, runtime);
  return resolved.scopedModels.some(
    ({ model }) => model.provider === pair.provider && model.id === pair.model,
  )
    ? "included"
    : "excluded";
}

export async function includeDefaultInScope(
  scope: Scope,
  pair: Pair,
  runtime: ModelRuntime,
): Promise<string[]> {
  if (!scope || scope.invalid || !scope.value?.length)
    throw new ProviderDefaultsFileError(
      "Cannot safely update the enabled-model scope. Reload and try again.",
    );
  const before = await resolveModelScopeWithDiagnostics(scope.value, runtime);
  const patterns = [...scope.value, `${pair.provider}/${pair.model}`];
  const after = await resolveModelScopeWithDiagnostics(patterns, runtime);
  const identities = (models: typeof before.scopedModels) =>
    new Set(models.map(({ model }) => `${model.provider}\0${model.id}`));
  const oldModels = identities(before.scopedModels);
  const newModels = identities(after.scopedModels);
  const selected = `${pair.provider}\0${pair.model}`;
  if (
    !newModels.has(selected) ||
    [...newModels].some((id) => !oldModels.has(id) && id !== selected) ||
    [...oldModels].some((id) => !newModels.has(id))
  )
    throw new ProviderDefaultsFileError(
      "Pi cannot add this model to the scope safely. Edit enabledModels manually.",
    );
  return patterns;
}
