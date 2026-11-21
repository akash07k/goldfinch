import { afterEach, expect, it } from "bun:test";
import { rejects } from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { startPiSession } from "./session";
import { cleanupFixtures, fixture } from "../test-fixture";

afterEach(cleanupFixtures);

const bindings = {
  onError: ({ error }: { error: string }) => {
    throw new Error(error);
  },
};

it("preserves an explicit model and thinking level on reopen without changing defaults", async () => {
  const { root, cwd, agentDir } = await fixture();
  const settingsFile = join(agentDir, "settings.json");
  const settings = JSON.stringify({
    defaultProvider: "anthropic",
    defaultModel: "claude-sonnet-4-6",
    defaultThinkingLevel: "low",
  });
  await writeFile(settingsFile, settings);
  const manager = SessionManager.create(cwd, join(root, "sessions"));
  const initialSelection = {
    provider: "anthropic",
    modelId: "claude-haiku-4-5",
    thinkingLevel: "high" as const,
  };
  const result = await startPiSession({
    sessionManager: manager,
    initialSelection,
    askProjectTrust: async () => true,
    bindings,
  });
  if (!result) throw new Error("Session was unexpectedly canceled");
  try {
    expect(result.session.model?.id).toBe(initialSelection.modelId);
    expect(result.session.thinkingLevel).toBe(initialSelection.thinkingLevel);
    manager.appendMessage({ role: "user", content: "Fixture", timestamp: 1 });
  } finally {
    result.session.dispose();
  }
  const file = manager.getSessionFile();
  if (!file) throw new Error("Missing session file");
  const reopened = await startPiSession({
    sessionManager: SessionManager.open(file, manager.getSessionDir(), cwd),
    askProjectTrust: async () => true,
    bindings,
  });
  if (!reopened) throw new Error("Session was unexpectedly canceled");
  try {
    expect(reopened.session.model?.id).toBe(initialSelection.modelId);
    expect(reopened.session.thinkingLevel).toBe(initialSelection.thinkingLevel);
    expect(await readFile(settingsFile, "utf8")).toBe(settings);
  } finally {
    reopened.session.dispose();
  }
});

it("reports an unavailable requested model instead of using a startup default", async () => {
  const { manager } = await fixture();
  await rejects(
    startPiSession({
      sessionManager: manager,
      initialSelection: { provider: "anthropic", modelId: "missing-model", thinkingLevel: "off" },
      askProjectTrust: async () => true,
      bindings,
    }),
    /Cannot restore model anthropic\/missing-model/,
  );
  expect(manager.getEntries()).toEqual([]);
});

it("uses the requested model instead of the copied history's unavailable selection", async () => {
  const { root, cwd } = await fixture();
  const manager = SessionManager.create(cwd, join(root, "sessions"));
  manager.appendModelChange("llama.cpp", "missing-model");
  manager.appendMessage({ role: "user", content: "Fixture", timestamp: 1 });
  const result = await startPiSession({
    sessionManager: manager,
    initialSelection: {
      provider: "anthropic",
      modelId: "claude-haiku-4-5",
      thinkingLevel: "high",
    },
    askProjectTrust: async () => true,
    bindings,
  });
  if (!result) throw new Error("Session was unexpectedly canceled");
  try {
    expect(result.session.model?.id).toBe("claude-haiku-4-5");
    expect(result.session.thinkingLevel).toBe("high");
  } finally {
    result.session.dispose();
  }
});

it("reports missing credentials for the requested model", async () => {
  const { manager } = await fixture(false);
  await rejects(
    startPiSession({
      sessionManager: manager,
      initialSelection: {
        provider: "anthropic",
        modelId: "claude-haiku-4-5",
        thinkingLevel: "high",
      },
      askProjectTrust: async () => true,
      bindings,
    }),
    /Cannot restore model anthropic\/claude-haiku-4-5/,
  );
});
