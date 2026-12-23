import { expect } from "bun:test";
import { copyFile, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { removeTestDirectory, testTempRoot } from "../test-temp";
import { attachFixtureProcess, FixtureStillRunning, runFixtureProcess } from "./fixture-process";
import type { FixtureStage } from "./fixture-process";
import { releaseGitEnvironment } from "./git-environment";
import { prepareRelease } from "./release";

const fixtures: string[] = [];
let pendingFixtureWork: Promise<void> | undefined;
const workerName = "GOLDFINCH_RELEASE_TEST_NAME";
const workerRoot = "GOLDFINCH_RELEASE_TEST_ROOT";

export function retainFixture(root: string) {
  const index = fixtures.indexOf(root);
  if (index >= 0) fixtures.splice(index, 1);
}

export async function cleanupFixtures() {
  if (pendingFixtureWork) await pendingFixtureWork;
  pendingFixtureWork = undefined;
  for (const root of fixtures.splice(0)) await removeTestDirectory(root);
}

export function trackFixtureWork(run: (stage: (name: FixtureStage) => void) => Promise<void>) {
  return () => {
    let stage = "preparing fixture";
    const warning = setTimeout(
      () => console.error(`Release fixture is waiting at ${stage}.`),
      4_000,
    );
    const work = run((name) => {
      stage = name;
      if (process.env[workerName]) console.error(`Release fixture stage: ${name}.`);
    });
    pendingFixtureWork = work.then(
      () => clearTimeout(warning),
      () => clearTimeout(warning),
    );
    return work;
  };
}

export function trackIsolatedFixtureWork(
  name: string,
  run: (stage: (name: FixtureStage) => void) => Promise<void>,
) {
  return trackFixtureWork(async (stage) => {
    if (process.env[workerName] === name) {
      const finish = await attachFixtureProcess();
      try {
        await run(stage);
      } finally {
        await finish();
      }
      return;
    }
    stage("starting isolated release test");
    const root = await mkdtemp(join(testTempRoot(), "goldfinch-release-isolated-"));
    fixtures.push(root);
    const pattern = `^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`;
    try {
      await runFixtureProcess(
        ["test", join(import.meta.dir, "release.test.ts"), "--test-name-pattern", pattern],
        { ...process.env, [workerName]: name, [workerRoot]: root },
        30_000,
      );
    } catch (error) {
      if (error instanceof FixtureStillRunning) {
        retainFixture(root);
        throw new Error(`${error.message} Fixture retained at ${root}`, { cause: error });
      }
      throw error;
    }
  });
}

export function git(root: string, ...args: string[]) {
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

export async function fixture() {
  const parent = process.env[workerName] && process.env[workerRoot];
  const directory = await mkdtemp(join(parent || testTempRoot(), "goldfinch-release-test-"));
  if (!parent) fixtures.push(directory);
  const root = join(directory, "work");
  const remote = join(directory, "remote.git");
  await mkdir(join(root, "apps", "desktop", "src-tauri"), { recursive: true });
  git(root, "init", "--initial-branch=main");
  git(root, "config", "user.name", "Release Test");
  git(root, "config", "user.email", "release-test@example.invalid");
  git(root, "config", "commit.gpgsign", "false");
  git(root, "config", "tag.gpgsign", "false");
  git(root, "config", "core.hooksPath", join(root, "no-hooks"));
  git(root, "config", "core.autocrlf", "false");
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
  git(directory, "init", "--bare", remote);
  git(root, "remote", "add", "origin", remote);
  git(root, "push", "--set-upstream", "origin", "main");
  return { root, remote, directory };
}

export async function release(root: string, answers: string[]) {
  const prompts: string[] = [];
  const reports: string[] = [];
  await prepareRelease(
    root,
    async (prompt) => {
      prompts.push(prompt);
      if (prompt.startsWith("Create the release commit")) return "yes";
      const answer = answers.shift();
      if (answer === undefined) throw new Error(`Unexpected prompt: ${prompt}`);
      return answer;
    },
    (message) => reports.push(message),
  );
  expect(answers).toEqual([]);
  return { prompts, reports };
}

export async function acceptRelease(prompt: string) {
  return prompt.startsWith("Create the release commit") ? "yes" : "";
}

export async function addFeature(root: string) {
  await writeFile(
    join(root, "CHANGELOG.md"),
    (await readFile(join(root, "CHANGELOG.md"), "utf8")).replace(
      "## Unreleased\n\n",
      "## Unreleased\n\n- Another feature.\n\n",
    ),
  );
  git(root, "add", "CHANGELOG.md");
  git(root, "commit", "-m", "feat: add another feature");
}

export async function addRouting(root: string) {
  await mkdir(join(root, ".github", "workflows"), { recursive: true });
  await mkdir(join(root, "tools", "release"), { recursive: true });
  await copyFile(
    join(import.meta.dir, "..", "..", ".github", "workflows", "release.yml"),
    join(root, ".github", "workflows", "release.yml"),
  );
  await copyFile(
    join(import.meta.dir, "..", "..", ".github", "workflows", "ci.yml"),
    join(root, ".github", "workflows", "ci.yml"),
  );
  await copyFile(join(import.meta.dir, "route.mjs"), join(root, "tools", "release", "route.mjs"));
  git(root, "add", ".github", "tools");
  git(root, "commit", "-m", "feat: add release routing");
}

export function route(root: string, tag: string, output: string, sha: string) {
  return Bun.spawnSync(["node", join(import.meta.dir, "route.mjs")], {
    cwd: root,
    env: {
      ...process.env,
      GITHUB_REF: `refs/tags/${tag}`,
      GITHUB_REF_NAME: tag,
      GITHUB_SHA: sha,
      GITHUB_OUTPUT: output,
    },
    stderr: "pipe",
    windowsHide: true,
  });
}

export async function routed(root: string, directory: string, tag: string, name: string) {
  const output = join(directory, `${name}.output`);
  const sha = git(root, "rev-parse", `refs/tags/${tag}^{commit}`);
  const child = route(root, tag, output, sha);
  expect(new TextDecoder().decode(child.stderr)).toBe("");
  expect(child.exitCode).toBe(0);
  return readFile(output, "utf8");
}
