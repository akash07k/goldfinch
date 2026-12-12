import { afterEach, expect, it } from "bun:test";
import { rejects } from "node:assert/strict";
import { mkdir, symlink, writeFile } from "node:fs/promises";
import { join, sep } from "node:path";
import { suggestPaths } from "./conversation-paths";
import { cleanupFixtures, fixture } from "../../test-fixture";

afterEach(cleanupFixtures);

it("suggests matching files and directories relative to the session", async () => {
  const { cwd } = await fixture();
  await mkdir(join(cwd, "my folder"));
  await writeFile(join(cwd, "my file.txt"), "file");
  await writeFile(join(cwd, "my folder", "nested.txt"), "file");
  expect(await suggestPaths(cwd, "my")).toEqual({
    items: [
      { path: "my folder/", directory: true },
      { path: "my file.txt", directory: false },
    ],
    warnings: [],
  });
  expect(await suggestPaths(cwd, `my folder${sep}nes`)).toEqual({
    items: [{ path: `my folder${sep}nested.txt`, directory: false }],
    warnings: [],
  });
  await rejects(suggestPaths(cwd, "missing/file"));
});

it("keeps usable matches and reports an unresolved symlink", async () => {
  const { cwd } = await fixture();
  await writeFile(join(cwd, "match-good.txt"), "file");
  await symlink(join(cwd, "missing-target"), join(cwd, "match-broken"), "junction");
  const result = await suggestPaths(cwd, "match");
  expect(result.items).toEqual([{ path: "match-good.txt", directory: false }]);
  expect(result.warnings).toHaveLength(1);
  expect(result.warnings[0]).toContain("match-broken");
});
