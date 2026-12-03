import {
  validateProviderDefaultsSaveResult,
  validateProviderDefaultsState,
  type ProviderDefaultsRequest,
} from "contracts";
import { postJson, requestJson } from "../../../platform/http";

type Target = ProviderDefaultsRequest["target"];
type Save = Extract<ProviderDefaultsRequest, { action: "save" }>;

export async function loadProviderDefaults(target: Target) {
  return validateProviderDefaultsState(
    await requestJson(
      "/api/settings/provider-defaults",
      "Cannot load Pi defaults",
      postJson({ action: "load", target }),
    ),
  );
}

export async function saveProviderDefaults(request: Save) {
  return validateProviderDefaultsSaveResult(
    await requestJson(
      "/api/settings/provider-defaults",
      "Cannot save Pi defaults",
      postJson(request),
    ),
  );
}
