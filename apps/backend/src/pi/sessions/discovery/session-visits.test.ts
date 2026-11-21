import { afterEach, expect, it } from "bun:test";
import { rejects } from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { cleanupFixtures, fixture } from "../../test-fixture";
import { createSessionVisits } from "./session-visits";

afterEach(cleanupFixtures);

it("persists visit order, revisits, and replacement of a restored unsent session", async () => {
  const { root, cwd } = await fixture(false);
  const first = { cwd, sessionFile: join(root, "first.jsonl") };
  const second = { cwd, sessionFile: join(root, "second.jsonl") };
  const replacement = { cwd, sessionFile: join(root, "restored.jsonl") };
  const store = createSessionVisits(root);
  expect(await store.load()).toEqual([]);
  await Promise.all([store.record(first), store.record(second)]);
  expect(await store.load()).toEqual([second, first]);
  await store.record(first);
  expect(await createSessionVisits(root).load()).toEqual([first, second]);
  await store.record(replacement, first.sessionFile);
  expect(await createSessionVisits(root).load()).toEqual([replacement, second]);
  expect(Bun.TOML.parse(await readFile(join(root, "session-visits.toml"), "utf8"))).toEqual({
    visits: [replacement, second],
  });
});

it("reports invalid stored history without replacing it", async () => {
  const { root, cwd } = await fixture(false);
  const path = join(root, "session-visits.toml");
  const invalid = "invalid = [";
  await writeFile(path, invalid);
  const store = createSessionVisits(root);
  await rejects(store.load(), /Invalid session visits/);
  await rejects(
    store.record({ cwd, sessionFile: join(root, "one.jsonl") }),
    /Invalid session visits/,
  );
  expect(await readFile(path, "utf8")).toBe(invalid);
  await writeFile(path, "visits = []\n");
  await store.record({ cwd, sessionFile: join(root, "one.jsonl") });
  expect(await store.load()).toHaveLength(1);
});

it("removes a deleted session from visit history without changing other visits", async () => {
  const { root, cwd } = await fixture(false);
  const target = { cwd, sessionFile: join(root, "target.jsonl") };
  const other = { cwd, sessionFile: join(root, "other.jsonl") };
  const store = createSessionVisits(root);
  await store.record(target);
  await store.record(other);
  await store.remove(target.sessionFile);
  expect(await createSessionVisits(root).load()).toEqual([other]);
});
