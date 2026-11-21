import { afterEach, expect, it } from "bun:test";
import { rejects } from "node:assert/strict";
import { lstat, readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { cleanupFixtures, fixture } from "../../test-fixture";
import {
  createProviderDefaultsFiles,
  ProviderDefaultsChangedError,
} from "./provider-defaults-file";

afterEach(cleanupFixtures);

it("updates and clears a default pair without changing unrelated Pi settings", async () => {
  const { agentDir } = await fixture(false);
  const path = join(agentDir, "settings.json");
  await writeFile(
    path,
    '\uFEFF{\n  "theme": "dark",\n  "enabledModels": ["other/*"],\n  "nested": {"keep": true}\n}\n',
  );
  const files = createProviderDefaultsFiles();
  const initial = await files.load(path);
  await files.save(path, initial.revision, { defaultProvider: "local", defaultModel: "one" });
  const saved = await files.load(path);
  expect(saved.settings).toEqual({
    theme: "dark",
    enabledModels: ["other/*"],
    nested: { keep: true },
    defaultProvider: "local",
    defaultModel: "one",
  });
  expect((await readFile(path, "utf8")).startsWith("\uFEFF")).toBe(true);
  await files.save(path, saved.revision, { defaultProvider: undefined, defaultModel: undefined });
  expect((await files.load(path)).settings).toEqual(initial.settings);
});

it("edits and clears individual nested settings without replacing siblings", async () => {
  const { agentDir } = await fixture(false);
  const path = join(agentDir, "settings.json");
  await writeFile(
    path,
    '\uFEFF{\n  "compaction": {"enabled": true, "custom": {"keep": 1}, "modelOverrides": {"local/a": {"reserveTokens": 10, "keepRecentTokens": 20}}},\n  "theme": "dark"\n}\n',
  );
  const files = createProviderDefaultsFiles();
  const initial = await files.load(path);
  await files.savePaths(path, initial.revision, [
    { path: ["compaction", "modelOverrides", "local/a", "reserveTokens"], value: 30 },
    { path: ["compaction", "modelOverrides", "local/a", "keepRecentTokens"], value: undefined },
    { path: ["retry", "enabled"], value: true },
    { path: ["missing", "value"], value: undefined },
  ]);
  expect((await files.load(path)).settings).toEqual({
    compaction: {
      enabled: true,
      custom: { keep: 1 },
      modelOverrides: { "local/a": { reserveTokens: 30 } },
    },
    retry: { enabled: true },
    theme: "dark",
  });
  expect((await readFile(path, "utf8")).startsWith("\uFEFF")).toBe(true);
});

it("refuses ambiguous or non-object parents of nested settings without writing", async () => {
  const { agentDir } = await fixture(false);
  const path = join(agentDir, "settings.json");
  const files = createProviderDefaultsFiles();
  for (const original of [
    '{"compaction":{"enabled":true,"enabled":false}}',
    '{"compaction":null}',
    '{"compaction":["value"]}',
  ]) {
    await writeFile(path, original);
    const snapshot = await files.load(path);
    await rejects(
      files.savePaths(path, snapshot.revision, [{ path: ["compaction", "enabled"], value: true }]),
      /duplicate keys|parent must be an object/,
    );
    expect(await readFile(path, "utf8")).toBe(original);
  }
});

it("preserves external changes and refuses ambiguous settings", async () => {
  const { agentDir } = await fixture(false);
  const path = join(agentDir, "settings.json");
  const files = createProviderDefaultsFiles();
  const initial = await files.load(path);
  const external = '{"theme":"external"}';
  await writeFile(path, external);
  await rejects(
    files.save(path, initial.revision, { defaultProvider: "local", defaultModel: "one" }),
    ProviderDefaultsChangedError,
  );
  expect(await readFile(path, "utf8")).toBe(external);
  for (const invalid of ['{"theme":1,"theme":2}', '{ "theme": "dark", }', "[]"]) {
    await writeFile(path, invalid);
    await rejects(files.load(path));
    expect(await readFile(path, "utf8")).toBe(invalid);
  }
});

it("refuses a save when an observed inherited settings file changes", async () => {
  const { agentDir, cwd } = await fixture(false);
  const global = join(agentDir, "settings.json");
  const project = join(cwd, ".pi", "settings.json");
  const files = createProviderDefaultsFiles();
  await writeFile(global, '{"enabledModels":["old/*"]}');
  const inherited = await files.load(global);
  const target = await files.load(project);
  await writeFile(global, '{"enabledModels":["new/*"]}');
  await rejects(
    files.save(project, target.revision, { defaultProvider: "local", defaultModel: "one" }, [
      { path: global, revision: inherited.revision },
    ]),
    ProviderDefaultsChangedError,
  );
  expect((await files.load(project)).settings).toEqual({});
});

it("creates project settings and preserves symbolic-link targets", async () => {
  const { cwd } = await fixture(false);
  const path = join(cwd, ".pi", "settings.json");
  const files = createProviderDefaultsFiles();
  const initial = await files.load(path);
  await files.save(path, initial.revision, {
    defaultProvider: "local",
    defaultModel: "one",
    enabledModels: ["local/one"],
  });
  const linked = join(cwd, ".pi", "linked-settings.json");
  await symlink(path, linked, "file");
  const loaded = await files.load(linked);
  await files.save(linked, loaded.revision, { defaultModel: "two" });
  expect((await lstat(linked)).isSymbolicLink()).toBe(true);
  expect((await files.load(path)).settings).toEqual({
    defaultProvider: "local",
    defaultModel: "two",
    enabledModels: ["local/one"],
  });
});
