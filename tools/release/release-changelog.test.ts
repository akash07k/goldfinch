import { afterEach, expect, it } from "bun:test";
import { rejects } from "node:assert/strict";
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { testTempRoot } from "../test-temp";
import { releaseGitEnvironment } from "./git-environment";
import { prepareRelease } from "./release";

const fixtures: string[] = [];

afterEach(async () => {
  for (const root of fixtures.splice(0)) await rm(root, { recursive: true, force: true });
});

function git(root: string, ...args: string[]) {
  const result = Bun.spawnSync(["git", "--no-pager", ...args], {
    cwd: root,
    env: releaseGitEnvironment(process.env, {
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: join(root, "no-config"),
    }),
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  if (result.exitCode !== 0) throw new Error(new TextDecoder().decode(result.stderr));
  return new TextDecoder().decode(result.stdout).trim();
}

async function fixture() {
  const root = await mkdtemp(join(testTempRoot(), "goldfinch-release-changelog-"));
  fixtures.push(root);
  git(root, "init", "--initial-branch=main");
  const hooks = join(root, "no-hooks").replaceAll("\\", "/");
  await appendFile(
    join(root, ".git", "config"),
    `\n[user]\n\tname = Release Test\n\temail = release-test@example.invalid\n[commit]\n\tgpgsign = false\n[tag]\n\tgpgsign = false\n[core]\n\thooksPath = ${hooks}\n\tautocrlf = false\n[branch "main"]\n\tremote = origin\n\tmerge = refs/heads/main\n`,
  );
  await mkdir(join(root, "apps", "desktop", "src-tauri"), { recursive: true });
  await writeFile(
    join(root, "apps", "desktop", "src-tauri", "Cargo.toml"),
    '[package]\nname = "goldfinch"\nversion = "0.1.0"\n',
  );
  await writeFile(
    join(root, "Cargo.lock"),
    'version = 4\n\n[[package]]\nname = "goldfinch"\nversion = "0.1.0"\n',
  );
  await writeFile(
    join(root, "CHANGELOG.md"),
    "# Changelog\n\n## Unreleased\n\n- New feature.\n\n## 0.1.0\n\n- Initial release.\n",
  );
  git(root, "add", ".");
  git(root, "commit", "-m", "chore: initialize fixture");
  return root;
}

it.each([
  { local: false, staged: false, version: "0.2.0" },
  { local: true, staged: true, version: "0.2.0-beta.1" },
])(
  "includes reviewed changelog edits in a $version release while preserving unrelated staged work",
  async ({ local, staged, version }) => {
    const root = await fixture();
    git(root, "tag", "v0.1.0");
    const path = join(root, "CHANGELOG.md");
    await writeFile(path, (await readFile(path, "utf8")).replace("- New feature.", "- Reviewed."));
    if (staged) git(root, "add", "CHANGELOG.md");
    await writeFile(join(root, "unrelated.txt"), "staged change\n");
    git(root, "add", "unrelated.txt");
    const reports: string[] = [];
    const prompts: string[] = [];
    await prepareRelease(
      root,
      async (prompt) => {
        prompts.push(prompt);
        if (prompt.startsWith("Release version")) return version;
        if (prompt.startsWith("Create the release commit")) return "yes";
        return "n";
      },
      (message) => reports.push(message),
      { local },
    );
    expect(prompts.some((prompt) => prompt.startsWith("Create the release commit"))).toBe(true);
    expect(reports.join("\n")).toContain("- Reviewed.");
    const committed = git(root, "show", "HEAD:CHANGELOG.md");
    expect(committed).toContain(
      local ? "## Unreleased\n\n- Reviewed." : `## ${version}\n\n- Reviewed.`,
    );
    expect(git(root, "tag", "--points-at", "HEAD")).toBe(`v${version}`);
    expect(git(root, "diff", "--cached", "--name-only")).toBe("unrelated.txt");
  },
);

it("leaves changelog edits, commit, and tag untouched when release confirmation is declined", async () => {
  const root = await fixture();
  const path = join(root, "CHANGELOG.md");
  const edited = (await readFile(path, "utf8")).replace("- New feature.", "- Reviewed.");
  await writeFile(path, edited);
  const head = git(root, "rev-parse", "HEAD");
  const reports: string[] = [];
  await prepareRelease(
    root,
    async (prompt) => (prompt.startsWith("Release version") ? "" : "n"),
    (message) => reports.push(message),
  );
  expect(reports.join("\n")).toContain("no release commit or tag was created");
  expect(await readFile(path, "utf8")).toBe(edited);
  expect(git(root, "rev-parse", "HEAD")).toBe(head);
  expect(git(root, "tag", "--list")).toBe("");
});

it("refuses conflicting staged and unstaged changelog changes", async () => {
  const root = await fixture();
  const path = join(root, "CHANGELOG.md");
  await writeFile(path, `${await readFile(path, "utf8")}\n- Staged.\n`);
  git(root, "add", "CHANGELOG.md");
  await writeFile(path, `${await readFile(path, "utf8")}\n- Unstaged.\n`);
  const status = git(root, "status", "--porcelain");
  const head = git(root, "rev-parse", "HEAD");
  await rejects(
    prepareRelease(
      root,
      async () => "yes",
      () => {},
    ),
    /both staged and unstaged/,
  );
  expect(git(root, "status", "--porcelain")).toBe(status);
  expect(git(root, "rev-parse", "HEAD")).toBe(head);
  expect(git(root, "tag", "--list")).toBe("");
});

it("preserves a replacement for a staged changelog deletion", async () => {
  const root = await fixture();
  const path = join(root, "CHANGELOG.md");
  git(root, "rm", "CHANGELOG.md");
  const replacement = "# Changelog\n\n## Unreleased\n\n- Replacement.\n";
  await writeFile(path, replacement);
  const status = git(root, "status", "--porcelain");
  const head = git(root, "rev-parse", "HEAD");
  await rejects(
    prepareRelease(
      root,
      async () => "yes",
      () => {},
    ),
    /staged for deletion/,
  );
  expect(await readFile(path, "utf8")).toBe(replacement);
  expect(git(root, "status", "--porcelain")).toBe(status);
  expect(git(root, "rev-parse", "HEAD")).toBe(head);
  expect(git(root, "tag", "--list")).toBe("");
});

it("does not commit or tag a different branch after release confirmation", async () => {
  const root = await fixture();
  git(root, "branch", "other");
  const head = git(root, "rev-parse", "HEAD");
  await rejects(
    prepareRelease(
      root,
      async (prompt) => {
        if (prompt.startsWith("Release version")) return "";
        git(root, "switch", "other");
        return "yes";
      },
      () => {},
    ),
    /Branch or HEAD changed/,
  );
  expect(git(root, "rev-parse", "HEAD")).toBe(head);
  expect(git(root, "rev-parse", "main")).toBe(head);
  expect(git(root, "tag", "--list")).toBe("");
});

it("does not release after HEAD changes during confirmation", async () => {
  const root = await fixture();
  const head = git(root, "rev-parse", "HEAD");
  await rejects(
    prepareRelease(
      root,
      async (prompt) => {
        if (prompt.startsWith("Release version")) return "";
        git(root, "commit", "--allow-empty", "-m", "chore: concurrent change");
        return "yes";
      },
      () => {},
    ),
    /Branch or HEAD changed/,
  );
  expect(git(root, "rev-parse", "HEAD^")).toBe(head);
  expect(git(root, "log", "-1", "--format=%s")).toBe("chore: concurrent change");
  expect(git(root, "tag", "--list")).toBe("");
});

it("does not commit changelog edits made after the release notes were shown", async () => {
  const root = await fixture();
  const path = join(root, "CHANGELOG.md");
  const edited = `${await readFile(path, "utf8")}\n- Late edit.\n`;
  const head = git(root, "rev-parse", "HEAD");
  await rejects(
    prepareRelease(
      root,
      async (prompt) => {
        if (prompt.startsWith("Release version")) return "";
        await writeFile(path, edited);
        return "yes";
      },
      () => {},
    ),
    /changed while preparing the release/,
  );
  expect(await readFile(path, "utf8")).toBe(edited);
  expect(git(root, "rev-parse", "HEAD")).toBe(head);
  expect(git(root, "tag", "--list")).toBe("");
});
