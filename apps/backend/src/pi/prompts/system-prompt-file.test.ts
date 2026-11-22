import { afterEach, expect, it } from "bun:test";
import { rejects } from "node:assert/strict";
import { lstat, readFile, symlink, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createSystemPromptFiles } from "./system-prompt-file";
import { cleanupFixtures, fixture } from "../test-fixture";

afterEach(cleanupFixtures);

it("distinguishes a missing prompt from an empty prompt and removes it", async () => {
  const { agentDir } = await fixture(false);
  const path = join(agentDir, "SYSTEM.md");
  const files = createSystemPromptFiles();
  const missing = await files.load(path);
  expect(missing.content).toBeNull();
  await files.save(path, missing.revision, "");
  const empty = await files.load(path);
  expect(empty.content).toBe("");
  await files.remove(path, empty.revision);
  expect((await files.load(path)).content).toBeNull();
});

it("rejects stale writes and removals without changing the external edit", async () => {
  const { agentDir } = await fixture(false);
  const path = join(agentDir, "SYSTEM.md");
  const files = createSystemPromptFiles();
  await writeFile(path, "old");
  const snapshot = await files.load(path);
  await writeFile(path, "external");
  await rejects(files.save(path, snapshot.revision, "draft"), { message: /changed/ });
  await rejects(files.remove(path, snapshot.revision), { message: /changed/ });
  expect(await readFile(path, "utf8")).toBe("external");
});

it("updates a symbolic link's target but removes only the link", async () => {
  const { agentDir } = await fixture(false);
  const path = join(agentDir, "APPEND_SYSTEM.md");
  const target = join(agentDir, "target.md");
  const files = createSystemPromptFiles();
  await writeFile(target, "before");
  await symlink(target, path, "file");
  const snapshot = await files.load(path);
  expect(snapshot.linked).toBe(true);
  await files.save(path, snapshot.revision, "after");
  expect((await lstat(path)).isSymbolicLink()).toBe(true);
  expect(await readFile(target, "utf8")).toBe("after");
  await files.remove(path, (await files.load(path)).revision);
  expect(await readFile(target, "utf8")).toBe("after");
  expect((await files.load(path)).content).toBeNull();
});

it("rejects a retargeted symbolic link", async () => {
  const { agentDir } = await fixture(false);
  const path = join(agentDir, "SYSTEM.md");
  const first = join(agentDir, "first.md");
  const second = join(agentDir, "second.md");
  const files = createSystemPromptFiles();
  await writeFile(first, "same");
  await writeFile(second, "same");
  await symlink(first, path, "file");
  const snapshot = await files.load(path);
  await unlink(path);
  await symlink(second, path, "file");
  await rejects(files.save(path, snapshot.revision, "draft"), { message: /changed/ });
  expect(await readFile(second, "utf8")).toBe("same");
});

it("does not allow overlapping edits to overwrite each other", async () => {
  const { agentDir } = await fixture(false);
  const path = join(agentDir, "SYSTEM.md");
  const files = createSystemPromptFiles();
  const snapshot = await files.load(path);
  const results = await Promise.allSettled([
    files.save(path, snapshot.revision, "first"),
    files.save(path, snapshot.revision, "second"),
  ]);
  expect(results[0]?.status).toBe("fulfilled");
  expect(results[1]?.status).toBe("rejected");
  expect(await readFile(path, "utf8")).toBe("first");
});
