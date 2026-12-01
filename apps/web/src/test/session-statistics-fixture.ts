export const sessionStatisticsExtras = {
  usageBreakdown: [],
  cacheRebilling: { missedTokens: 0, missedCost: 0, missCount: 0, costKnown: true },
  cacheWarming: { mode: "idle" as const, state: "inactive" as const },
};
