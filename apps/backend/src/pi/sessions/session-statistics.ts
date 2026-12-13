import type { SessionEntry } from "@earendil-works/pi-coding-agent";

type Assistant = Extract<
  Extract<SessionEntry, { type: "message" }>["message"],
  { role: "assistant" }
>;
type Usage = Assistant["usage"];

type Breakdown = { key: string; tokens: number; cost: number; costKnown: boolean };
type Previous = { promptTokens: number; reportedCache: boolean };

function tokens(usage: Usage) {
  return usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
}

function costKnown(usage: Usage) {
  return (
    usage.cost.totalFromProvider === true ||
    (["input", "output", "cacheRead", "cacheWrite"] as const).every(
      (field) => usage[field] === 0 || usage.cost[field] > 0,
    )
  );
}

// Keep these calculations aligned with Pi 1.10.0's non-exported usage-totals and cache-stats.
export function usageBreakdown(entries: SessionEntry[]): Breakdown[] {
  const grouped = new Map<string, Breakdown>();
  for (const entry of entries) {
    let key: string | undefined;
    let usage: Usage | undefined;
    if (entry.type === "message" && entry.message.role === "assistant") {
      key = `${entry.message.provider}/${entry.message.responseModel ?? entry.message.model}`;
      usage = entry.message.usage;
    } else if (entry.type === "usage") {
      key = `${entry.provider}/${entry.model}`;
      usage = entry.usage;
    } else if (entry.type === "message" && entry.message.role === "toolResult") {
      key = "Tools/summaries";
      usage = entry.message.usage;
    } else if (entry.type === "compaction" || entry.type === "branch_summary") {
      key = "Tools/summaries";
      usage = entry.usage;
    }
    if (!key || !usage) continue;
    const item = grouped.get(key) ?? { key, tokens: 0, cost: 0, costKnown: true };
    item.tokens += tokens(usage);
    item.cost += usage.cost.total;
    item.costKnown &&= costKnown(usage);
    grouped.set(key, item);
  }
  return [...grouped.values()]
    .filter((item) => item.cost > 0 || item.tokens > 0)
    .sort((a, b) => b.cost - a.cost);
}

export function cacheRebilling(
  entries: SessionEntry[],
  cacheReadPrice: (provider: string, model: string) => number | undefined,
) {
  let previous: Previous | undefined;
  const result = { missedTokens: 0, missedCost: 0, missCount: 0, costKnown: true };
  for (const entry of entries) {
    if (entry.type === "compaction" || entry.type === "branch_summary") {
      previous = undefined;
    } else if (entry.type === "usage" && entry.kind === "cache_warm") {
      const { input, cacheRead, cacheWrite } = entry.usage;
      const promptTokens = input + cacheRead + cacheWrite;
      if (promptTokens > 0) previous = { promptTokens, reportedCache: true };
    } else if (entry.type === "message" && entry.message.role === "assistant") {
      const message = entry.message;
      const { input, cacheRead, cacheWrite, cost } = message.usage;
      const promptTokens = input + cacheRead + cacheWrite;
      if (previous && promptTokens > 0 && (cacheRead + cacheWrite > 0 || previous.reportedCache)) {
        const missed = Math.min(previous.promptTokens, promptTokens) - cacheRead;
        if (missed > 1024) {
          result.missedTokens += missed;
          result.missCount++;
          const paidTokens = input + cacheWrite;
          const paidKnown =
            (input === 0 || cost.input > 0) && (cacheWrite === 0 || cost.cacheWrite > 0);
          const readCost =
            cacheRead > 0 ? cost.cacheRead : cacheReadPrice(message.provider, message.model);
          if (!paidKnown || readCost === undefined || readCost <= 0) {
            result.costKnown = false;
          } else {
            const paidRate = (cost.input + cost.cacheWrite) / paidTokens;
            const readRate = cacheRead > 0 ? readCost / cacheRead : readCost / 1_000_000;
            result.missedCost += missed * Math.max(0, paidRate - readRate);
          }
        }
      }
      if (promptTokens > 0)
        previous = {
          promptTokens,
          reportedCache: (previous?.reportedCache ?? false) || cacheRead + cacheWrite > 0,
        };
    }
  }
  return result;
}
