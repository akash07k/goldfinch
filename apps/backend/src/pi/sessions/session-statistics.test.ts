import { afterEach, expect, it } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  ProjectTrustStore,
  SessionManager,
  type SessionEntry,
} from "@earendil-works/pi-coding-agent";
import { validateSessionStats } from "contracts";
import { conversationRoutes } from "../../server/conversation/conversation-routes";
import { createConversation } from "../conversation/conversation";
import { cacheRebilling, usageBreakdown } from "./session-statistics";
import { cleanupFixtures, fixture, guardFixtureNetwork, loadFaux } from "../test-fixture";

type Assistant = Extract<
  Extract<SessionEntry, { type: "message" }>["message"],
  { role: "assistant" }
>;
type Usage = Assistant["usage"];

afterEach(cleanupFixtures);

function usage(input: number, cacheRead = 0, cacheWrite = 0, output = 0): Usage {
  const cost = {
    input: input * 0.000002,
    output: output * 0.000004,
    cacheRead: cacheRead * 0.0000002,
    cacheWrite: cacheWrite * 0.0000025,
    total: 0,
  };
  cost.total = cost.input + cost.output + cost.cacheRead + cost.cacheWrite;
  return {
    input,
    output,
    cacheRead,
    cacheWrite,
    totalTokens: input + output + cacheRead + cacheWrite,
    cost,
  };
}

async function assistant(model: string, value: Usage, responseModel?: string): Promise<Assistant> {
  guardFixtureNetwork();
  const { fauxAssistantMessage } = await loadFaux();
  return {
    ...fauxAssistantMessage("answer"),
    provider: "provider",
    model,
    responseModel,
    usage: value,
  };
}

it("reconciles all branches, response models, warm usage and tool and summary usage", async () => {
  const manager = SessionManager.inMemory();
  const root = manager.appendMessage({ role: "user", content: "question", timestamp: 1 });
  manager.appendMessage(await assistant("auto", usage(10, 4, 2, 1), "resolved"));
  manager.appendUsage("cache_warm", "provider", "resolved", usage(1, 3));
  manager.appendMessage({
    role: "toolResult",
    toolCallId: "call",
    toolName: "tool",
    content: [],
    isError: false,
    timestamp: 2,
    usage: usage(2, 0, 0, 1),
  });
  manager.appendCompaction("summary", root, 1, undefined, undefined, usage(3));
  manager.branchWithSummary(root, "branch", undefined, undefined, usage(4));
  manager.appendMessage(await assistant("other", usage(5, 0, 0, 1)));

  const breakdown = usageBreakdown(manager.getEntries());
  expect(breakdown).toHaveLength(3);
  expect(breakdown.find((item) => item.key === "provider/resolved")).toMatchObject({
    tokens: 21,
    costKnown: true,
  });
  expect(breakdown.find((item) => item.key === "Tools/summaries")).toMatchObject({
    tokens: 10,
    costKnown: true,
  });
  expect(breakdown.find((item) => item.key === "provider/other")?.tokens).toBe(6);
  expect(breakdown.reduce((sum, item) => sum + item.tokens, 0)).toBe(37);
  expect(breakdown.reduce((sum, item) => sum + item.cost, 0)).toBeCloseTo(
    usage(10, 4, 2, 1).cost.total +
      usage(1, 3).cost.total +
      usage(2, 0, 0, 1).cost.total +
      usage(3).cost.total +
      usage(4).cost.total +
      usage(5, 0, 0, 1).cost.total,
  );
});

it("counts cache misses above the noise floor, including model changes and warmed requests", async () => {
  const manager = SessionManager.inMemory();
  manager.appendMessage(await assistant("one", usage(0, 3000)));
  manager.appendMessage(await assistant("one", usage(1024, 1976)));
  manager.appendUsage("cache_warm", "provider", "one", usage(0, 4000));
  manager.appendMessage(await assistant("two", usage(2500, 1500)));
  const result = cacheRebilling(manager.getEntries(), () => undefined);
  expect(result.missCount).toBe(1);
  expect(result.missedTokens).toBe(2500);
  expect(result.missedCost).toBeCloseTo(0.0045);
  expect(result.costKnown).toBe(true);
});

it("keeps warm and assistant usage together when the served model differs from the requested model", async () => {
  const manager = SessionManager.inMemory();
  manager.appendUsage("cache_warm", "provider", "served", usage(0, 4000));
  manager.appendMessage(await assistant("requested", usage(2500, 1500), "served"));

  expect(cacheRebilling(manager.getEntries(), () => undefined)).toMatchObject({
    missCount: 1,
    missedTokens: 2500,
    costKnown: true,
  });
  expect(usageBreakdown(manager.getEntries())).toMatchObject([
    { key: "provider/served", tokens: 8000 },
  ]);
});

it("uses catalog read pricing for full misses and resets after compaction and branch summaries", async () => {
  const manager = SessionManager.inMemory();
  const root = manager.appendMessage({ role: "user", content: "question", timestamp: 1 });
  manager.appendMessage(await assistant("one", usage(0, 3000)));
  manager.appendMessage(await assistant("one", usage(3000)));
  manager.appendCompaction("summary", root, 1);
  manager.appendMessage(await assistant("one", usage(3000)));
  manager.branchWithSummary(root, "branch");
  manager.appendMessage(await assistant("one", usage(3000)));
  const result = cacheRebilling(manager.getEntries(), () => 0.2);
  expect(result).toMatchObject({ missCount: 1, missedTokens: 3000, costKnown: true });
  expect(result.missedCost).toBeCloseTo(0.0054);
});

it("does not claim unknown costs are zero, while preserving provider-reported zero", async () => {
  const manager = SessionManager.inMemory();
  manager.appendMessage(await assistant("one", usage(0, 3000)));
  const unknown = usage(3000);
  unknown.cost.input = 0;
  unknown.cost.total = 0;
  manager.appendMessage(await assistant("missing", unknown));
  const reported = usage(1);
  reported.cost.input = 0;
  reported.cost.total = 0;
  reported.cost.totalFromProvider = true;
  manager.appendUsage("other", "provider", "free", reported);
  const breakdown = usageBreakdown(manager.getEntries());
  expect(breakdown.find((item) => item.key === "provider/missing")?.costKnown).toBe(false);
  expect(breakdown.find((item) => item.key === "provider/free")?.costKnown).toBe(true);
  expect(cacheRebilling(manager.getEntries(), () => undefined)).toMatchObject({
    missedTokens: 3000,
    missCount: 1,
    costKnown: false,
  });
});

it("reports an unavailable read price separately and ignores providers without cache activity", async () => {
  const manager = SessionManager.inMemory();
  manager.appendMessage(await assistant("one", usage(3000)));
  manager.appendMessage(await assistant("one", usage(3000)));
  expect(cacheRebilling(manager.getEntries(), () => undefined).missCount).toBe(0);
  manager.appendMessage(await assistant("one", usage(0, 3000)));
  manager.appendMessage(await assistant("one", usage(3000)));
  expect(cacheRebilling(manager.getEntries(), () => undefined)).toMatchObject({
    missedTokens: 3000,
    missCount: 1,
    costKnown: false,
  });
});

it("returns a validated breakdown that reconciles with Pi's all-branches session totals", async () => {
  const { cwd, agentDir, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const root = manager.appendMessage({ role: "user", content: "question", timestamp: 1 });
  manager.appendMessage(await assistant("auto", usage(10, 4, 2, 1), "resolved"));
  manager.appendCompaction("summary", root, 1, undefined, undefined, usage(3));
  manager.branch(root);
  manager.appendUsage("cache_warm", "provider", "resolved", usage(1, 3));
  manager.appendMessage(await assistant("other", usage(5, 0, 0, 1)));
  const conversation = createConversation(
    () => {},
    () => {},
  );
  try {
    expect(await conversation.open(manager)).toBe(true);
    const response = await conversationRoutes(conversation, () => {}).request("/stats", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId: manager.getSessionId() }),
    });
    expect(response.status).toBe(200);
    const stats = validateSessionStats(await response.json());
    expect(stats.tokens.total).toBe(30);
    expect(stats.usageBreakdown.reduce((sum, item) => sum + item.tokens, 0)).toBe(
      stats.tokens.total,
    );
    expect(stats.usageBreakdown.reduce((sum, item) => sum + item.cost, 0)).toBeCloseTo(stats.cost);
  } finally {
    await conversation.close();
  }
});

it("includes usage recorded by a Pi extension in session statistics", async () => {
  const { cwd, agentDir, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  await writeFile(
    join(cwd, ".pi", "extensions", "usage.js"),
    `export default (pi) => pi.on("session_start", () => pi.appendUsage({
      kind: "subagent", provider: "fixture", model: "worker", usage: ${JSON.stringify(usage(42))}
    }));`,
  );
  const conversation = createConversation(
    () => {},
    () => {},
  );
  try {
    expect(await conversation.open(manager)).toBe(true);
    const response = await conversationRoutes(conversation, () => {}).request("/stats", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId: manager.getSessionId() }),
    });
    expect(response.status).toBe(200);
    const stats = validateSessionStats(await response.json());
    expect(stats.tokens.total).toBe(42);
    expect(stats.usageBreakdown).toContainEqual(
      expect.objectContaining({ key: "fixture/worker", tokens: 42 }),
    );
  } finally {
    await conversation.close();
  }
});
