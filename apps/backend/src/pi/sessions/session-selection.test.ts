import { afterEach, expect, it } from "bun:test";
import { rejects } from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { clearedEntryType } from "./manager";
import { startPiSession } from "./session";
import { cleanupFixtures, fixture, loadFaux } from "../test-fixture";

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

it("keeps the model and thinking level when a cleared session is reopened", async () => {
  const { root, cwd, agentDir } = await fixture();
  await writeFile(
    join(agentDir, "settings.json"),
    JSON.stringify({
      defaultProvider: "anthropic",
      defaultModel: "claude-sonnet-4-6",
      defaultThinkingLevel: "low",
    }),
  );
  const manager = SessionManager.create(cwd, join(root, "sessions"));
  const { fauxAssistantMessage } = await loadFaux();
  manager.appendMessage({ role: "user", content: "Fixture", timestamp: 1 });
  manager.appendMessage(fauxAssistantMessage("Answer"));
  // The same entries that /clear writes.
  manager.resetLeaf();
  manager.appendModelChange("anthropic", "claude-haiku-4-5");
  manager.appendThinkingLevelChange("high");
  manager.appendCustomEntry(clearedEntryType);
  const reopened = await startPiSession({
    sessionManager: SessionManager.open(manager.getSessionFile()!, manager.getSessionDir(), cwd),
    askProjectTrust: async () => true,
    bindings,
  });
  if (!reopened) throw new Error("Session was unexpectedly canceled");
  try {
    expect(reopened.session.messages).toEqual([]);
    expect(reopened.session.model?.id).toBe("claude-haiku-4-5");
    expect(reopened.session.thinkingLevel).toBe("high");
  } finally {
    reopened.session.dispose();
  }
});

it("warns and keeps the saved choice when a cleared session's model is unavailable", async () => {
  const { root, cwd } = await fixture();
  const manager = SessionManager.create(cwd, join(root, "sessions"));
  const { fauxAssistantMessage } = await loadFaux();
  manager.appendMessage({ role: "user", content: "Fixture", timestamp: 1 });
  manager.appendMessage(fauxAssistantMessage("Answer"));
  manager.resetLeaf();
  manager.appendModelChange("anthropic", "missing-model");
  manager.appendThinkingLevelChange("high");
  manager.appendCustomEntry(clearedEntryType);
  const reopened = await startPiSession({
    sessionManager: SessionManager.open(manager.getSessionFile()!, manager.getSessionDir(), cwd),
    askProjectTrust: async () => true,
    bindings,
  });
  if (!reopened) throw new Error("Session was unexpectedly canceled");
  try {
    expect(reopened.diagnostics).toContainEqual({
      type: "warning",
      message: expect.stringContaining("Could not restore model anthropic/missing-model. Using "),
    });
    const saved = SessionManager.open(manager.getSessionFile()!).buildSessionContext();
    expect(saved.model).toEqual({ provider: "anthropic", modelId: "missing-model" });
    expect(saved.thinkingLevel).toBe("high");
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
