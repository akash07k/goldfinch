import {
  validateSettings,
  validateSoundThemes,
  validatePiProfileStatus,
  type AccessibilityAction,
  type PiProfile,
} from "contracts";
import { postJson, requestJson } from "../platform/http";

export async function saveAccessibility(action: AccessibilityAction) {
  return validateSettings(
    await requestJson(
      "/api/settings/accessibility",
      "Cannot save accessibility settings",
      postJson(action),
    ),
  );
}

export async function saveAutomaticCatalogRefresh(enabled: boolean) {
  return validateSettings(
    await requestJson(
      "/api/settings/automatic-catalog-refresh",
      "Cannot save provider settings",
      postJson({ enabled }),
    ),
  );
}

export async function loadSoundThemes() {
  return validateSoundThemes(
    await requestJson("/api/settings/sound-themes", "Cannot discover sound themes"),
  );
}

export async function loadPiProfile() {
  return validatePiProfileStatus(
    await requestJson("/api/settings/pi-profile", "Cannot load Pi profile"),
  );
}

export async function savePiProfile(profile: PiProfile) {
  return validatePiProfileStatus(
    await requestJson("/api/settings/pi-profile", "Cannot save Pi profile", postJson(profile)),
  );
}
