import {
  validateProviderDiscoveryResult,
  validateProviderEditorState,
  validateProviderSetupState,
  type ProviderEditorAction,
  type ProviderDiscoveryRequest,
  type ProviderSetupAction,
} from "contracts";
import { postJson, requestJson } from "../../platform/http";

export async function loadProviderSetup() {
  return validateProviderSetupState(await requestJson("/api/providers", "Cannot load providers"));
}

export async function sendProviderAction(action: ProviderSetupAction) {
  const result = await requestJson("/api/providers", "Cannot update provider", postJson(action));
  if (action.type === "cancel" && action.waitForCompletion) {
    if (typeof result !== "object" || result === null || !("flow" in result))
      throw new Error("Invalid provider cancellation response.");
    const outcome = validateProviderSetupState({ providers: [], flow: result.flow }).flow;
    if (!outcome || outcome.id !== action.id || outcome.status === "working")
      throw new Error("Invalid provider cancellation outcome.");
    return outcome;
  }
  if (action.type !== "refresh") return;
  if (
    typeof result !== "object" ||
    result === null ||
    !("refresh" in result) ||
    (result.refresh !== "complete" && result.refresh !== "queued")
  )
    throw new Error("Invalid provider refresh response.");
  return result.refresh;
}

export async function loadProviderEditor() {
  return validateProviderEditorState(
    await requestJson("/api/providers/editor", "Cannot load provider configuration"),
  );
}

export async function sendProviderEdit(action: ProviderEditorAction) {
  await requestJson(
    "/api/providers/editor",
    "Cannot update provider configuration",
    postJson(action),
  );
}

export async function discoverProviderModels(request: ProviderDiscoveryRequest) {
  return validateProviderDiscoveryResult(
    await requestJson(
      "/api/providers/editor/discover",
      "Cannot discover models",
      postJson(request),
    ),
  );
}
