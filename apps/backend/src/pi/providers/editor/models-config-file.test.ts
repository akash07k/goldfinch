import { afterEach, expect, it } from "bun:test";
import { rejects } from "node:assert/strict";
import { lstat, readFile, symlink, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  loadModelsConfig,
  ModelsConfigChangedError,
  ModelsConfigCommentError,
  saveModelsConfig,
} from "./models-config-file";
import { cleanupFixtures, fixture } from "../../test-fixture";

afterEach(cleanupFixtures);

it("edits one field without losing comments or unrelated provider configuration", async () => {
  const { agentDir } = await fixture(false);
  const path = join(agentDir, "models.json");
  await writeFile(
    path,
    `\uFEFF{
  // Keep the user's provider note.
  "providers": {
    "local": {
      "apiKey": "$LOCAL_KEY",
      "models": [{ "id": "m", "samplingParams": { "temperature": 0.4 } }],
      "modelOverrides": { "other": { "samplingParamsByThinkingLevel": { "high": { "top_k": 8 } } } }
    },
    "other": { "baseUrl": "https://example.test" }
  }
}\n`,
  );
  const before = await loadModelsConfig(path);
  await saveModelsConfig(path, before.revision, [
    { path: ["providers", "local", "models", 0, "samplingParams", "temperature"], value: 0.8 },
  ]);
  const after = await loadModelsConfig(path);
  expect(after.config.providers.other).toEqual({ baseUrl: "https://example.test" });
  expect(after.config.providers.local).toEqual({
    apiKey: "$LOCAL_KEY",
    models: [{ id: "m", samplingParams: { temperature: 0.8 } }],
    modelOverrides: { other: { samplingParamsByThinkingLevel: { high: { top_k: 8 } } } },
  });
  const text = await readFile(path, "utf8");
  expect(text.startsWith("\uFEFF")).toBe(true);
  expect(text).toContain("// Keep the user's provider note.");
});

it("preserves external edits and keeps the requested edit unapplied", async () => {
  const { agentDir } = await fixture(false);
  const path = join(agentDir, "models.json");
  await writeFile(path, '{"providers":{"local":{"name":"Old"}}}');
  const loaded = await loadModelsConfig(path);
  const external = '{"providers":{"local":{"name":"External"}}}';
  await writeFile(path, external);
  await rejects(
    saveModelsConfig(path, loaded.revision, [
      { path: ["providers", "local", "name"], value: "Draft" },
    ]),
    ModelsConfigChangedError,
  );
  expect(await readFile(path, "utf8")).toBe(external);
});

it("does not silently remove comments associated with a deleted definition", async () => {
  const { agentDir } = await fixture(false);
  const path = join(agentDir, "models.json");
  const original = '{"providers":{"local":{"models":[{"id":"one", /* keep */ "name":"One"}]}}}';
  await writeFile(path, original);
  const loaded = await loadModelsConfig(path);
  await rejects(
    saveModelsConfig(path, loaded.revision, [
      { path: ["providers", "local", "models", 0], value: undefined },
    ]),
    ModelsConfigCommentError,
  );
  expect(await readFile(path, "utf8")).toBe(original);
});

it("rejects duplicate keys instead of editing an ineffective entry", async () => {
  const { agentDir } = await fixture(false);
  const path = join(agentDir, "models.json");
  const original = '{"providers":{"local":{"name":"one","name":"two"}}}';
  await writeFile(path, original);
  await rejects(loadModelsConfig(path), { message: /duplicate keys/ });
  expect(await readFile(path, "utf8")).toBe(original);
});

it("accepts Pi's empty configuration and preserves other root fields", async () => {
  const { agentDir } = await fixture(false);
  const path = join(agentDir, "models.json");
  await writeFile(path, '{"$schema":"https://pi.dev/schemas/models.schema.json"}');
  const loaded = await loadModelsConfig(path);
  expect(loaded.config.providers).toEqual({});
  await saveModelsConfig(path, loaded.revision, [
    { path: ["providers", "local"], value: { baseUrl: "http://localhost:1234" } },
  ]);
  expect((await loadModelsConfig(path)).config).toEqual({
    $schema: "https://pi.dev/schemas/models.schema.json",
    providers: { local: { baseUrl: "http://localhost:1234" } },
  });
});

it("edits a file with trailing commas, which Pi accepts", async () => {
  const { agentDir } = await fixture(false);
  const path = join(agentDir, "models.json");
  await writeFile(path, '{"providers":{"only":{"name":"a,]",},},}');
  const loaded = await loadModelsConfig(path);
  expect(loaded.config.providers).toEqual({ only: { name: "a,]" } });
  await saveModelsConfig(path, loaded.revision, [
    { path: ["providers", "only"], value: undefined },
  ]);
  expect((await loadModelsConfig(path)).config.providers).toEqual({});
});

it("rejects a missing array entry instead of deleting a different model", async () => {
  const { agentDir } = await fixture(false);
  const path = join(agentDir, "models.json");
  const original = '{"providers":{"local":{"models":[{"id":"one"}]}}}';
  await writeFile(path, original);
  const loaded = await loadModelsConfig(path);
  await rejects(
    saveModelsConfig(path, loaded.revision, [
      { path: ["providers", "local", "models", 1], value: undefined },
    ]),
    { message: /entry does not exist/ },
  );
  expect(await readFile(path, "utf8")).toBe(original);
});

it("reports a conflict if a configuration link is retargeted", async () => {
  const { agentDir } = await fixture(false);
  const original = join(agentDir, "first.json");
  const replacement = join(agentDir, "second.json");
  const linked = join(agentDir, "models.json");
  await writeFile(original, '{"providers":{}}');
  await writeFile(replacement, '{"providers":{}}');
  await symlink(original, linked, "file");
  const loaded = await loadModelsConfig(linked);
  await unlink(linked);
  await symlink(replacement, linked, "file");
  await rejects(
    saveModelsConfig(linked, loaded.revision, [
      { path: ["providers", "local"], value: { api: "openai-completions" } },
    ]),
    ModelsConfigChangedError,
  );
  expect(await readFile(original, "utf8")).toBe('{"providers":{}}');
  expect(await readFile(replacement, "utf8")).toBe('{"providers":{}}');
});

it("creates a missing configuration and preserves file symbolic links", async () => {
  const { agentDir } = await fixture(false);
  const path = join(agentDir, "models.json");
  const initial = await loadModelsConfig(path);
  await saveModelsConfig(path, initial.revision, [
    { path: ["providers", "first"], value: { baseUrl: "http://localhost:1234" } },
  ]);
  const linked = join(agentDir, "linked-models.json");
  await symlink(path, linked, "file");
  const loaded = await loadModelsConfig(linked);
  await saveModelsConfig(linked, loaded.revision, [
    { path: ["providers", "second"], value: { api: "openai-completions" } },
  ]);
  expect((await lstat(linked)).isSymbolicLink()).toBe(true);
  expect((await loadModelsConfig(path)).config.providers).toEqual({
    first: { baseUrl: "http://localhost:1234" },
    second: { api: "openai-completions" },
  });
});
