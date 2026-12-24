import type { ProviderEditorAction } from "contracts";

export type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

export type View =
  | { kind: "overview" }
  | { kind: "provider"; id: string; definition?: Record<string, unknown> }
  | {
      kind: "model";
      target: "custom" | "override";
      id: string;
      definition?: Record<string, unknown>;
      name?: string;
    }
  | { kind: "remove-provider" }
  | { kind: "remove-model"; target: "custom" | "override"; id: string };

export const savedMessages: Record<ProviderEditorAction["type"], string> = {
  "save-provider": "Provider saved.",
  "save-model": "Model saved.",
  "remove-provider": "Provider removed.",
  "remove-model": "Model removed.",
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function record(value: unknown): Record<string, unknown> | undefined {
  return isRecord(value) ? value : undefined;
}

function isJson(value: unknown): value is Json {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(isJson);
  const entries = record(value);
  return entries !== undefined && Object.values(entries).every(isJson);
}

export function parseJsonObject(text: string): Record<string, Json> {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error("Additional parameters must be a JSON object.");
  }
  const entries = record(value);
  if (!entries || !isJson(value) || Object.keys(entries).some((key) => !key))
    throw new Error(
      "Additional parameters must be a JSON object with nonempty names and finite values.",
    );
  return Object.fromEntries(
    Object.entries(entries).filter((entry): entry is [string, Json] => isJson(entry[1])),
  );
}

export function optionalPositiveInteger(text: string, label: string): number | null {
  if (!text.trim()) return null;
  const number = Number(text);
  if (!Number.isSafeInteger(number) || number <= 0)
    throw new Error(`${label} must be a positive whole number.`);
  return number;
}
