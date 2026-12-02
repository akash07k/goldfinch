import {
  validatePiSettingsSaveResult,
  validatePiSettingsState,
  type PiSettingsRequest,
} from "contracts";
import { postJson, requestJson } from "../../platform/http";

type Load = Extract<PiSettingsRequest, { action: "load" }>;
type Save = Extract<PiSettingsRequest, { action: "save" }>;

export async function loadPiSetting(request: Load) {
  return validatePiSettingsState(
    await requestJson("/api/settings/pi-settings", "Cannot load Pi setting", postJson(request)),
  );
}

export async function savePiSetting(request: Save) {
  return validatePiSettingsSaveResult(
    await requestJson("/api/settings/pi-settings", "Cannot save Pi setting", postJson(request)),
  );
}
