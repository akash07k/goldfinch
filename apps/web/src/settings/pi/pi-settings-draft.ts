import {
  getPiSettingsField,
  isPiSettingsValue,
  type PiSettingsField,
  type PiSettingsValue,
} from "contracts";

export function formatPiSetting(value: PiSettingsValue | null | undefined): string {
  if (Array.isArray(value)) return value.join("\n");
  return value == null ? "" : String(value);
}

export function parsePiSetting(fieldId: PiSettingsField, text: string) {
  const field = getPiSettingsField(fieldId);
  if (!field) return undefined;
  let value: unknown = text;
  if (field.kind === "boolean") {
    value = text === "true" ? true : text === "false" ? false : undefined;
  } else if (field.kind === "integer" || field.kind === "timeout") {
    value =
      text === "disabled" && field.kind === "timeout"
        ? text
        : text.trim()
          ? Number(text)
          : undefined;
  } else if (field.kind === "lines") {
    value = text === "" ? [] : text.split(/\r?\n/u).filter((line) => line !== "");
  }
  return isPiSettingsValue(fieldId, value) ? value : undefined;
}
