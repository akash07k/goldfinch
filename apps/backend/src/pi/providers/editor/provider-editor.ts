import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { ProviderEditorAction } from "contracts";
import {
  loadModelsConfig,
  ModelsConfigChangedError,
  saveModelsConfig,
  type Json,
  type ModelsConfigEdit,
} from "./models-config-file";
import { ProviderOperationBusyError, type createProviderSetup } from "../provider-setup";

type ObjectValue = { [key: string]: Json };

export class ProviderEditorError extends Error {}

function object(value: Json | undefined, label: string): ObjectValue {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new ProviderEditorError(`${label} must be an object in Pi's models.json.`);
  return value;
}

function has(value: ObjectValue, key: string): boolean {
  return Object.hasOwn(value, key);
}

function requireId(value: string) {
  if (!value.trim() || value.trim() !== value)
    throw new ProviderEditorError(
      "Provider and model IDs cannot be empty or have surrounding spaces.",
    );
}

export function parseProviderUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ProviderEditorError("Enter a valid provider base URL.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:")
    throw new ProviderEditorError("Provider base URLs must use HTTP or HTTPS.");
  return url;
}

function checkUrl(value: Json | undefined) {
  if (typeof value !== "string") throw new ProviderEditorError("A provider base URL is required.");
  parseProviderUrl(value);
}

function hasEntries(value: Json | undefined): boolean {
  return Boolean(
    value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length,
  );
}

function hasProviderConfiguration(provider: ObjectValue): boolean {
  return Boolean(
    provider.baseUrl ||
    provider.headers ||
    provider.compat ||
    provider.apiKey ||
    provider.oauth ||
    provider.authHeader !== undefined ||
    (Array.isArray(provider.models) && provider.models.length) ||
    hasEntries(provider.modelOverrides) ||
    hasEntries(provider.imageModelOverrides) ||
    hasEntries(provider.classifierModelOverrides),
  );
}

function fieldEdits(
  changes: ModelsConfigEdit[],
  base: (string | number)[],
  existing: ObjectValue,
  fields: ObjectValue,
) {
  for (const [key, value] of Object.entries(fields)) {
    if (value !== null || has(existing, key))
      changes.push({ path: [...base, key], value: value === null ? undefined : value });
  }
}

function models(provider: ObjectValue): ObjectValue[] {
  if (provider.models === undefined) return [];
  if (!Array.isArray(provider.models))
    throw new ProviderEditorError("Provider models must be an array.");
  const entries = provider.models.map((value) => object(value, "Each model"));
  // Pi lets models of different types share an ID.
  const keys = entries.map((entry) => JSON.stringify([entry.type ?? "chat", entry.id]));
  if (
    entries.some((entry) => typeof entry.id !== "string" || !entry.id) ||
    new Set(keys).size !== entries.length
  )
    throw new ProviderEditorError("Provider models must have distinct, nonempty IDs.");
  return entries;
}

export function createProviderEditor(
  runtime: ModelRuntime,
  setup: ReturnType<typeof createProviderSetup>,
  path: string,
) {
  return {
    async load() {
      try {
        await setup.refresh();
      } catch (error) {
        // While another operation (such as a llama.cpp download) runs, show the current data.
        if (!(error instanceof ProviderOperationBusyError) && !setup.refreshFailed()) throw error;
      }
      const loaded = await loadModelsConfig(path);
      return {
        ...loaded,
        ...(setup.refreshFailed()
          ? {
              refreshError:
                "Cannot refresh Pi provider configuration. Registered models and authentication status may be out of date.",
            }
          : {}),
        models: runtime.getModels().map((model) => ({
          provider: model.provider,
          id: model.id,
          name: model.name,
          api: model.api,
          contextWindow: model.contextWindow,
          maxTokens: model.maxTokens,
          reasoning: model.reasoning,
          input: model.input,
        })),
        registeredProviders: runtime.getProviders().map((provider) => provider.id),
      };
    },
    async apply(action: ProviderEditorAction) {
      if (action.type !== "remove-provider") requireId(action.provider);
      if ("model" in action) requireId(action.model);
      let saved = false;
      let credentialRemovalFailed = false;
      try {
        await setup.editConfiguration(action.provider, async () => {
          if (setup.refreshFailed() && action.type !== "remove-provider")
            throw new ProviderEditorError(
              "Refresh Pi provider configuration before making this change.",
            );
          const loaded = await loadModelsConfig(path);
          if (loaded.revision !== action.revision) throw new ModelsConfigChangedError();
          const definitions = loaded.config.providers;
          const exists = has(definitions, action.provider);
          const provider =
            exists && action.type !== "remove-provider"
              ? object(definitions[action.provider], "The provider")
              : {};
          const base = ["providers", action.provider];
          const edits: ModelsConfigEdit[] = [];

          if (action.type === "save-provider") {
            if (action.create === exists)
              throw new ProviderEditorError(
                action.create ? "That provider definition already exists." : "Provider not found.",
              );
            const registered = runtime.getProvider(action.provider);
            if (action.create && registered && !action.collisionConfirmed)
              throw new ProviderEditorError(
                "Confirm that this provider shares an existing identity.",
              );
            const next = { ...provider };
            for (const [key, value] of Object.entries(action.fields)) {
              if (value === null) delete next[key];
              else next[key] = value;
            }
            const configuredModels = new Set(models(provider).map((model) => model.id));
            const managed =
              runtime.getRegisteredNativeProvider(action.provider) !== undefined ||
              runtime.getRegisteredProviderConfig(action.provider) !== undefined ||
              runtime.getModels(action.provider).some((model) => !configuredModels.has(model.id));
            if (
              !registered ||
              (!managed && typeof provider.baseUrl === "string" && typeof provider.api === "string")
            ) {
              checkUrl(next.baseUrl);
              if (!next.api)
                throw new ProviderEditorError("Choose an API type for this provider definition.");
            } else if (typeof action.fields.baseUrl === "string") {
              checkUrl(action.fields.baseUrl);
            }
            if (!hasProviderConfiguration(next))
              throw new ProviderEditorError(
                "Add a provider configuration such as a base URL, key, headers, or model override.",
              );
            if (!exists) edits.push({ path: base, value: {} });
            fieldEdits(edits, base, provider, action.fields);
          } else if (action.type === "remove-provider") {
            if (!exists) throw new ProviderEditorError("Provider definition not found.");
            edits.push({ path: base, value: undefined });
          } else {
            const entries = models(provider);
            // A chat model takes precedence over another type that shares its ID.
            let index = entries.findIndex(
              (model) => model.id === action.model && (model.type ?? "chat") === "chat",
            );
            if (index < 0 && !(action.type === "save-model" && action.create))
              index = entries.findIndex((model) => model.id === action.model);
            const overrides =
              provider.modelOverrides === undefined
                ? {}
                : object(provider.modelOverrides, "Model overrides");
            const overrideExists = has(overrides, action.model);
            const isCustom = action.target === "custom";
            const targetExists = isCustom ? index >= 0 : overrideExists;
            const modelBase = isCustom
              ? [...base, "models", targetExists ? index : entries.length]
              : [...base, "modelOverrides", action.model];
            const current = targetExists
              ? isCustom
                ? entries[index]
                : object(overrides[action.model], "The model override")
              : {};
            if (!current) throw new ProviderEditorError("Model definition not found.");

            if (action.type === "remove-model") {
              if (!targetExists)
                throw new ProviderEditorError("Model definition or override not found.");
              const next = { ...provider };
              if (isCustom) next.models = entries.filter((_, entryIndex) => entryIndex !== index);
              else {
                const remaining = { ...overrides };
                delete remaining[action.model];
                next.modelOverrides = remaining;
              }
              if (!hasProviderConfiguration(next)) {
                if (Object.keys(provider).length !== 1)
                  throw new ProviderEditorError(
                    "Removing the final model would leave an invalid provider. Remove the provider definition instead after reviewing its other fields.",
                  );
                edits.push({ path: base, value: undefined });
              } else edits.push({ path: modelBase, value: undefined });
            } else {
              if (action.create === targetExists)
                throw new ProviderEditorError(
                  action.create ? "That model definition already exists." : "Model not found.",
                );
              if (
                isCustom &&
                action.create &&
                runtime.getModel(action.provider, action.model) &&
                !action.collisionConfirmed
              ) {
                throw new ProviderEditorError(
                  "Confirm that this model shares an existing identity.",
                );
              }
              if (!exists) edits.push({ path: base, value: {} });
              if (!targetExists) {
                if (isCustom) {
                  edits.push({ path: modelBase, value: { id: action.model } });
                } else {
                  edits.push({ path: modelBase, value: {} });
                }
              }
              fieldEdits(edits, modelBase, current, action.fields);
              const oldSampling =
                current.samplingParams === undefined
                  ? {}
                  : object(current.samplingParams, "Sampling parameters");
              const samplingBase = [...modelBase, "samplingParams"];
              for (const name of action.sampling.remove) {
                if (has(oldSampling, name))
                  edits.push({ path: [...samplingBase, name], value: undefined });
              }
              for (const [name, value] of Object.entries(action.sampling.set))
                edits.push({ path: [...samplingBase, name], value });
            }
          }
          await saveModelsConfig(path, loaded.revision, edits);
          saved = true;
          if (action.type === "remove-provider" && action.removeCredential) {
            try {
              await runtime.logout(action.provider);
            } catch {
              credentialRemovalFailed = true;
            }
          }
        });
      } catch (error) {
        if (saved && credentialRemovalFailed)
          throw new ProviderEditorError(
            "The definition was removed, but credential removal could not be confirmed and model refresh failed.",
          );
        throw error;
      }
      if (credentialRemovalFailed)
        throw new ProviderEditorError(
          "The definition was removed, but credential removal could not be confirmed.",
        );
    },
  };
}
