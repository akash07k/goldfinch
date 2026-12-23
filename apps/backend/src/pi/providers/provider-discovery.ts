import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { ProviderDiscoveryRequest } from "contracts";
import { loadModelsConfig, ModelsConfigChangedError } from "./editor/models-config-file";
import { ProviderEditorError } from "./editor/provider-editor";
import { ProviderOperationBusyError, type createProviderSetup } from "./provider-setup";

export async function discoverProviderModels(
  runtime: ModelRuntime,
  setup: ReturnType<typeof createProviderSetup>,
  path: string,
  request: ProviderDiscoveryRequest,
) {
  await setup.refresh();
  if (setup.snapshot()?.status === "working") throw new ProviderOperationBusyError();
  const config = await loadModelsConfig(path);
  if (config.revision !== request.revision) throw new ModelsConfigChangedError();
  const provider = config.config.providers[request.provider];
  if (!provider || typeof provider !== "object" || Array.isArray(provider))
    throw new ProviderEditorError("Save the provider definition before discovering models.");
  const { baseUrl, api } = provider;
  if (typeof baseUrl !== "string" || typeof api !== "string")
    throw new ProviderEditorError("A saved base URL and API type are required for discovery.");
  if (
    ![
      "openai-completions",
      "openai-responses",
      "anthropic-messages",
      "google-generative-ai",
    ].includes(api)
  )
    throw new ProviderEditorError("Discovery is not supported for this API. Add models manually.");
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new ProviderEditorError("Enter a valid provider base URL.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:")
    throw new ProviderEditorError("Provider base URLs must use HTTP or HTTPS.");
  const effective = runtime.getProvider(request.provider)?.baseUrl;
  if (effective && new URL(effective).href !== url.href)
    throw new ProviderEditorError(
      "Pi resolves a different provider URL. Discovery is unavailable for this definition.",
    );
  const prefix = url.pathname.replace(/\/+$/u, "");
  const versioned = api !== "anthropic-messages" || prefix.endsWith("/v1");
  url.pathname = versioned ? `${prefix}/models` : `${prefix}/v1/models`;
  url.hash = "";

  try {
    const auth = await runtime.getAuth(request.provider);
    const headers = new Headers();
    const omitted = new Set<string>();
    for (const [name, value] of Object.entries(auth?.auth.headers ?? {})) {
      if (value === null) omitted.add(name.toLowerCase());
      else headers.set(name, value);
    }
    const key = auth?.auth.apiKey;
    if (key) {
      const name =
        api === "anthropic-messages"
          ? "x-api-key"
          : api === "google-generative-ai"
            ? "x-goog-api-key"
            : "authorization";
      if (!headers.has(name) && !omitted.has(name))
        headers.set(name, name === "authorization" ? `Bearer ${key}` : key);
    }
    if (
      api === "anthropic-messages" &&
      !headers.has("anthropic-version") &&
      !omitted.has("anthropic-version")
    )
      headers.set("anthropic-version", "2023-06-01");
    const models: { id: string; name: string }[] = [];
    const cursorParameter = api === "anthropic-messages" ? "after_id" : "pageToken";
    const seen = new Set<string>();
    const initialCursor = url.searchParams.get(cursorParameter);
    if (initialCursor) seen.add(initialCursor);
    const signal = AbortSignal.timeout(15000);
    while (true) {
      const response = await fetch(url, { headers, redirect: "error", signal });
      if (!response.ok) throw new Error("Discovery request failed");
      const value: unknown = await response.json();
      if (!value || typeof value !== "object") throw new Error("Invalid model list");
      const list = "data" in value ? value.data : "models" in value ? value.models : undefined;
      if (!Array.isArray(list)) throw new Error("Invalid model list");
      for (const item of list) {
        if (!item || typeof item !== "object") continue;
        const rawId = "id" in item ? item.id : "name" in item ? item.name : undefined;
        if (typeof rawId !== "string" || !rawId.trim()) continue;
        const id = api === "google-generative-ai" ? rawId.replace(/^models\//u, "") : rawId;
        if (!id.trim()) continue;
        const name =
          "display_name" in item && typeof item.display_name === "string"
            ? item.display_name
            : "displayName" in item && typeof item.displayName === "string"
              ? item.displayName
              : id;
        models.push({ id, name });
      }
      let next: unknown;
      if (api === "anthropic-messages" && "has_more" in value) {
        if (typeof value.has_more !== "boolean") throw new Error("Invalid pagination");
        if (value.has_more) {
          next = "last_id" in value ? value.last_id : null;
          if (typeof next !== "string" || !next) throw new Error("Invalid pagination");
        }
      } else if (api === "google-generative-ai" && "nextPageToken" in value) {
        next = value.nextPageToken;
      }
      if (next === undefined || next === "") break;
      if (typeof next !== "string" || seen.has(next)) throw new Error("Invalid pagination");
      seen.add(next);
      url.searchParams.set(cursorParameter, next);
    }
    return { models };
  } catch {
    throw new ProviderEditorError(
      "Model discovery failed. Check the endpoint and credentials, or add models manually.",
    );
  }
}
