type UsageField =
  | "input"
  | "output"
  | "cacheRead"
  | "cacheWrite"
  | "cacheWrite1h"
  | "reasoning"
  | "totalTokens";
type CostField = "input" | "output" | "cacheRead" | "cacheWrite" | "total";

export type AssistantRequest = {
  provider?: string;
  model?: string;
  responseModel?: string;
  thinkingLevel?: string;
  providerThinkingLevel?: string;
  durationMs?: number;
  stopReason?: string;
  rawStopReason?: string;
  pending: boolean;
  usage: Partial<Record<UsageField, number>>;
  cost: Partial<Record<CostField, number>>;
  totalFromProvider: boolean;
};

const usageFields: UsageField[] = [
  "input",
  "output",
  "cacheRead",
  "cacheWrite",
  "cacheWrite1h",
  "reasoning",
  "totalTokens",
];
const costFields: CostField[] = ["input", "output", "cacheRead", "cacheWrite", "total"];

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function nonnegative(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function optionalText(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

export function assistantRequest(
  message: Record<string, unknown>,
  pending: boolean,
): AssistantRequest {
  const usage = pending ? {} : record(message.usage);
  const cost = record(usage.cost);
  return {
    provider: optionalText(message.provider),
    model: optionalText(message.model),
    responseModel: optionalText(message.responseModel),
    thinkingLevel: optionalText(message.thinkingLevel),
    providerThinkingLevel: optionalText(message.providerThinkingLevel),
    durationMs: nonnegative(message.durationMs),
    stopReason: optionalText(message.stopReason),
    rawStopReason: optionalText(message.rawStopReason),
    pending,
    usage: Object.fromEntries(
      usageFields.flatMap((field) => {
        const value = nonnegative(usage[field]);
        return value === undefined ? [] : [[field, value]];
      }),
    ),
    cost: Object.fromEntries(
      costFields.flatMap((field) => {
        const value = nonnegative(cost[field]);
        return value === undefined ? [] : [[field, value]];
      }),
    ),
    totalFromProvider: cost.totalFromProvider === true,
  };
}

export function usageValue(request: AssistantRequest, field: UsageField): number | undefined {
  return request.usage[field];
}

export function costValue(request: AssistantRequest, field: CostField): number | undefined {
  const value = request.cost[field];
  if (
    field === "total" &&
    !request.totalFromProvider &&
    (["input", "output", "cacheRead", "cacheWrite"] as const).some(
      (component) => costValue(request, component) === undefined,
    )
  )
    return undefined;
  if (value !== 0 || (field === "total" && request.totalFromProvider)) return value;
  const relatedFields: UsageField[] =
    field === "total" ? ["input", "output", "cacheRead", "cacheWrite"] : [field];
  return relatedFields.every((name) => request.usage[name] === 0) ? value : undefined;
}

export function total(values: (number | undefined)[]): string {
  const available = values.filter((value): value is number => value !== undefined);
  if (!available.length) return "unavailable";
  const sum = Number(available.reduce((result, value) => result + value, 0).toPrecision(15));
  return available.length === values.length
    ? String(sum)
    : `${sum} (partial; ${available.length} of ${values.length} requests)`;
}

export function totalCostSource(requests: AssistantRequest[]): string {
  const sources = new Set(
    requests
      .filter((request) => costValue(request, "total") !== undefined)
      .map((request) => (request.totalFromProvider ? "provider-reported" : "catalog estimate")),
  );
  return sources.size === 0 ? "source unavailable" : [...sources].join(" and ");
}
