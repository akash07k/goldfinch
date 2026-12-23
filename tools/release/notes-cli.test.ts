import { afterEach, expect, it } from "bun:test";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { removeTestDirectory, testTempRoot } from "../test-temp";
import { releaseGitEnvironment } from "./git-environment";
import { draftReleaseNotes } from "./release";

const fixtures: string[] = [];
const decoder = new TextDecoder();

afterEach(async () => {
  for (const root of fixtures.splice(0)) await removeTestDirectory(root);
});

function run(root: string, command: string[], input?: string) {
  return Bun.spawnSync(command, {
    cwd: root,
    env: releaseGitEnvironment(process.env, {
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: join(root, "no-config"),
    }),
    stdout: "pipe",
    stderr: "pipe",
    stdin: input === undefined ? "ignore" : new TextEncoder().encode(input),
    windowsHide: true,
  });
}

function git(root: string, ...args: string[]) {
  const result = run(root, ["git", "--no-pager", ...args]);
  if (result.exitCode !== 0) throw new Error(decoder.decode(result.stderr));
}

async function fixture() {
  const root = await mkdtemp(join(testTempRoot(), "goldfinch-notes-test-"));
  fixtures.push(root);
  git(root, "init", "--initial-branch=main");
  git(root, "config", "user.name", "Release Test");
  git(root, "config", "user.email", "release-test@example.invalid");
  git(root, "config", "commit.gpgsign", "false");
  git(root, "config", "core.hooksPath", join(root, "no-hooks"));
  await writeFile(join(root, "CHANGELOG.md"), "# Changelog\n\n## Unreleased\n\n- Curated notes.\n");
  git(root, "add", "CHANGELOG.md");
  git(root, "commit", "-m", "feat: initial feature");
  return root;
}

function notes(root: string, input?: string) {
  return run(
    root,
    [process.execPath, "--no-install", join(import.meta.dir, "notes-main.ts")],
    input,
  );
}

it("keeps the first release manual when only a prerelease tag exists", async () => {
  const root = await fixture();
  git(root, "tag", "v0.1.0-rc.1");
  const before = await readFile(join(root, "CHANGELOG.md"), "utf8");
  const result = notes(root);
  expect(result.exitCode).toBe(0);
  expect(decoder.decode(result.stdout)).toContain("No merged stable release tag found");
  expect(decoder.decode(result.stdout)).not.toContain("initial feature");
  expect(await readFile(join(root, "CHANGELOG.md"), "utf8")).toBe(before);
});

it("appends only feature and fix subjects since the highest merged stable tag after confirmation", async () => {
  const root = await fixture();
  git(root, "tag", "v0.1.0");
  git(root, "commit", "--allow-empty", "-m", "fix: repair first");
  git(root, "tag", "v0.2.0-rc.1");
  git(root, "commit", "--allow-empty", "-m", "feat(ui)!: add action");
  git(root, "commit", "--allow-empty", "-m", "chore: tidy");
  git(root, "tag", "v0.0.9");
  git(root, "commit", "--allow-empty", "-m", "fix(api): repair second");
  git(root, "switch", "-c", "other");
  git(root, "commit", "--allow-empty", "-m", "feat: unmerged feature");
  git(root, "tag", "v1.0.0");
  git(root, "switch", "main");
  const before = await readFile(join(root, "CHANGELOG.md"), "utf8");
  const declined = notes(root, "n\n");
  expect(decoder.decode(declined.stdout)).toContain("changelog is unchanged");
  expect(await readFile(join(root, "CHANGELOG.md"), "utf8")).toBe(before);
  const result = notes(root, "yes\n");
  const output = decoder.decode(result.stdout);
  const changelog = await readFile(join(root, "CHANGELOG.md"), "utf8");
  expect(result.exitCode).toBe(0);
  expect(output).toContain("Draft notes since v0.1.0 added to CHANGELOG.md");
  expect(changelog).toContain("- Curated notes.\n\n### Features\n\n- feat(ui)!: add action");
  expect(changelog).toContain("### Fixes\n\n- fix: repair first\n- fix(api): repair second");
  expect(changelog).not.toContain("initial feature");
  expect(changelog).not.toContain("chore: tidy");
  expect(changelog).not.toContain("unmerged feature");
  const rerun = notes(root, "n\n");
  expect(decoder.decode(rerun.stdout)).toContain("may duplicate entries");
  expect(await readFile(join(root, "CHANGELOG.md"), "utf8")).toBe(changelog);
});

it("writes a draft without prompting when Unreleased is empty", async () => {
  const root = await fixture();
  git(root, "tag", "v0.1.0");
  git(root, "commit", "--allow-empty", "-m", "feat: add feature");
  await writeFile(
    join(root, "CHANGELOG.md"),
    "# Changelog\n\n## Unreleased\n\n## 0.1.0\n\n- Old.\n",
  );
  const result = notes(root);
  expect(result.exitCode).toBe(0);
  expect(await readFile(join(root, "CHANGELOG.md"), "utf8")).toBe(
    "# Changelog\n\n## Unreleased\n\n### Features\n\n- feat: add feature\n\n## 0.1.0\n\n- Old.\n",
  );
});

it("does not overwrite changelog edits made while confirming the draft", async () => {
  const root = await fixture();
  git(root, "tag", "v0.1.0");
  git(root, "commit", "--allow-empty", "-m", "fix: repair");
  const path = join(root, "CHANGELOG.md");
  const edited = "# Changelog\n\n## Unreleased\n\n- New edit.\n";
  await expect(
    draftReleaseNotes(root, async () => {
      await writeFile(path, edited);
      return "yes";
    }),
  ).rejects.toThrow("CHANGELOG.md changed");
  expect(await readFile(path, "utf8")).toBe(edited);
});

it("reports an empty draft when there are no matching commits", async () => {
  const root = await fixture();
  git(root, "tag", "v0.1.0");
  git(root, "commit", "--allow-empty", "-m", "chore: tidy");
  const result = notes(root);
  expect(result.exitCode).toBe(0);
  expect(decoder.decode(result.stdout)).toContain("No feat or fix commits found since v0.1.0.");
});
