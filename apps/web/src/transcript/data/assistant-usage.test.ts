import { expect, it } from "vite-plus/test";
import { assistantRequest, costValue, total, totalCostSource, usageValue } from "./assistant-usage";
import { transcriptMessages } from "./transcript-messages";

it("preserves each assistant request and excludes tool and compaction usage", () => {
  const messages = transcriptMessages({
    sessionId: "session",
    entries: [
      { id: "question", entry: { type: "message", message: { role: "user", content: "Hi" } } },
      {
        id: "first",
        entry: {
          type: "message",
          message: {
            role: "assistant",
            content: [],
            provider: "example",
            model: "requested",
            responseModel: "served",
            thinkingLevel: "high",
            providerThinkingLevel: "extra",
            durationMs: 120,
            stopReason: "toolUse",
            rawStopReason: "tool_calls",
            usage: {
              input: 20,
              output: 10,
              cacheRead: 2,
              cacheWrite: 3,
              cacheWrite1h: 1,
              reasoning: 4,
              totalTokens: 35,
              cost: {
                input: 0.1,
                output: 0.2,
                cacheRead: 0.01,
                cacheWrite: 0.02,
                total: 0.4,
                totalFromProvider: true,
              },
            },
          },
        },
      },
      {
        id: "separate-usage",
        entry: { type: "usage", usage: { input: 999, totalTokens: 999 } },
      },
      { id: "second", entry: { type: "message", message: { role: "assistant", content: [] } } },
    ],
  });
  const requests = messages[1]?.requests;
  expect(requests).toHaveLength(2);
  expect(requests?.[0]).toMatchObject({
    provider: "example",
    model: "requested",
    responseModel: "served",
    thinkingLevel: "high",
    providerThinkingLevel: "extra",
    durationMs: 120,
    stopReason: "toolUse",
    rawStopReason: "tool_calls",
  });
  expect(total(requests?.map((request) => usageValue(request, "input")) ?? [])).toBe(
    "20 (partial; 1 of 2 requests)",
  );
  expect(total(requests?.map((request) => usageValue(request, "totalTokens")) ?? [])).toBe(
    "35 (partial; 1 of 2 requests)",
  );
  expect(requests?.[0]?.usage.reasoning).toBe(4);
});

it("distinguishes provider totals, catalog estimates, and unknown zero prices", () => {
  const usage = {
    input: 100,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
  const unknown = assistantRequest({ usage }, false);
  const reported = assistantRequest(
    { usage: { ...usage, cost: { ...usage.cost, totalFromProvider: true } } },
    false,
  );
  const estimated = assistantRequest(
    { usage: { ...usage, cost: { ...usage.cost, input: 0.1, total: 0.1 } } },
    false,
  );
  expect(costValue(unknown, "input")).toBeUndefined();
  expect(costValue(unknown, "total")).toBeUndefined();
  expect(costValue({ ...unknown, cost: { ...unknown.cost, total: 0.1 } }, "total")).toBeUndefined();
  expect(costValue(unknown, "output")).toBe(0);
  expect(costValue(reported, "total")).toBe(0);
  expect(totalCostSource([reported, estimated, unknown])).toBe(
    "provider-reported and catalog estimate",
  );
  expect(total([costValue(reported, "total"), costValue(estimated, "total"), undefined])).toBe(
    "0.1 (partial; 2 of 3 requests)",
  );
  expect(total([0.1, 0.2])).toBe("0.3");
});

it("does not present streaming placeholder usage or invalid values as completed usage", () => {
  const pending = assistantRequest({ usage: { input: 0, cost: { total: 0 } } }, true);
  const invalid = assistantRequest({ usage: { input: -1, output: Infinity } }, false);
  expect(usageValue(pending, "input")).toBeUndefined();
  expect(costValue(pending, "total")).toBeUndefined();
  expect(usageValue(invalid, "input")).toBeUndefined();
  expect(usageValue(invalid, "output")).toBeUndefined();
});
