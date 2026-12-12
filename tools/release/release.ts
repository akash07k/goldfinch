import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { readAppVersion } from "../portable/workspace";
import { prepareVersionFiles } from "./files";
import { parseVersion, prepareChangelog, suggestVersion } from "./notes";

type Prompt = (message: string) => Promise<string>;
type Report = (message: string) => void;

const releasePaths = [
  join("apps", "desktop", "src-tauri", "Cargo.toml"),
  "Cargo.lock",
  "CHANGELOG.md",
];

async function git(root: string, args: string[], allowMissing = false) {
  const child = Bun.spawn(["git", "--no-pager", ...args], {
    cwd: root,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, status] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (status !== 0 && !(allowMissing && status === 1)) {
    throw new Error(`git ${args[0]} failed: ${stderr.trim() || `exit code ${status}`}`);
  }
  return stdout.trim();
}

async function gitInteractive(root: string, args: string[]) {
  const child = Bun.spawn(["git", "--no-pager", ...args], {
    cwd: root,
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
  });
  const status = await child.exited;
  if (status !== 0) throw new Error(`git ${args[0]} failed with exit code ${status}.`);
}

function releaseVersion(tag: string) {
  if (!tag.startsWith("v")) return undefined;
  const version = tag.slice(1);
  try {
    parseVersion(version);
    return version;
  } catch (error) {
    if (
      error instanceof Error &&
      (error.message.startsWith("Invalid semantic version:") ||
        error.message.startsWith("Semantic version components are too large:"))
    ) {
      return undefined;
    }
    throw error;
  }
}

async function latestTags(root: string) {
  const output = await git(root, ["tag", "--merged", "HEAD", "--list", "v*"]);
  const tags = output
    .split("\n")
    .map((tag) => ({ tag: tag.trim(), version: releaseVersion(tag.trim()) }))
    .filter((entry): entry is { tag: string; version: string } => entry.version !== undefined)
    .sort((left, right) => Bun.semver.order(right.version, left.version));
  return { latest: tags[0], stable: tags.find((entry) => !parseVersion(entry.version).prerelease) };
}

async function suggested(root: string, current: string) {
  const { latest, stable } = await latestTags(root);
  if (!latest) return { suggestion: current, latest, stable };
  const baseline = stable ?? latest;
  const history = await git(root, ["log", "--format=%B%x00", `${baseline.tag}..HEAD`]);
  let suggestion = suggestVersion(
    baseline.version,
    history.split("\x00").map((text) => text.trim()),
  );
  if (
    parseVersion(latest.version).prerelease &&
    ((!stable && !history) || Bun.semver.order(suggestion, latest.version) <= 0)
  ) {
    const { major, minor, patch } = parseVersion(latest.version);
    suggestion = `${major}.${minor}.${patch}`;
  }
  return { suggestion, latest, stable };
}

async function pushDetails(root: string, branch: string) {
  const remote = await git(root, ["config", "--get", `branch.${branch}.remote`], true);
  const target = await git(root, ["config", "--get", `branch.${branch}.merge`], true);
  if (!remote || !target.startsWith("refs/heads/")) {
    throw new Error(`Branch ${branch} has no configured remote upstream.`);
  }
  return { remote, target };
}

async function requireCleanReleaseFiles(root: string) {
  if (
    await git(root, ["status", "--porcelain=v1", "--untracked-files=all", "--", ...releasePaths])
  ) {
    throw new Error("Commit or save changes to the release files before preparing a release.");
  }
}

export async function prepareRelease(root: string, ask: Prompt, report: Report) {
  const branch = await git(root, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  if (!branch) throw new Error("A checked-out branch is required to prepare a release.");
  await requireCleanReleaseFiles(root);

  const current = await readAppVersion(root);
  parseVersion(current);
  const { suggestion, latest, stable } = await suggested(root, current);
  const answer = (await ask(`Release version [${suggestion}]: `)).trim();
  const version = answer || suggestion;
  parseVersion(version);
  if (latest && Bun.semver.order(version, latest.version) <= 0) {
    throw new Error(`Version ${version} must be newer than release tag ${latest.tag}.`);
  }
  const tag = `v${version}`;
  if (await git(root, ["tag", "--list", tag])) throw new Error(`Tag ${tag} already exists.`);

  await requireCleanReleaseFiles(root);
  const contents = await Promise.all(
    releasePaths.map((path) => readFile(join(root, path), "utf8")),
  );
  const [manifest, lock, changelog] = contents;
  if (manifest === undefined || lock === undefined || changelog === undefined) {
    throw new Error("Cannot read the release files.");
  }
  const versions = prepareVersionFiles(manifest, lock, current, version);
  const preview = latest && parseVersion(latest.version);
  const previewStable = preview?.prerelease && `${preview.major}.${preview.minor}.${preview.patch}`;
  const notes = prepareChangelog(
    changelog,
    version,
    !stable && (version === current || version === previewStable),
  );
  const updated = [versions.manifest, versions.lock, notes.changelog];
  if (updated.every((text, index) => text === contents[index])) {
    throw new Error("The release has no version or changelog changes to commit.");
  }
  report(`Preparing ${tag} with these release notes:\n${notes.notes || "(no unreleased notes)"}`);

  try {
    for (const [index, path] of releasePaths.entries()) {
      const before = contents[index];
      const after = updated[index];
      if (before === undefined || after === undefined)
        throw new Error("Missing release file data.");
      if ((await readFile(join(root, path), "utf8")) !== before) {
        throw new Error(`${path} changed while preparing the release.`);
      }
      if (after !== before) await writeFile(join(root, path), after);
    }
    await gitInteractive(root, [
      "commit",
      "--only",
      "-m",
      `chore(release): ${tag}`,
      "--",
      ...releasePaths,
    ]);
    await gitInteractive(root, ["tag", tag]);
  } catch (error) {
    throw new Error(
      "Release preparation failed. Inspect the release files, commit, and tag before retrying.",
      {
        cause: error,
      },
    );
  }

  const commit = await git(root, ["rev-parse", "HEAD"]);
  let upstream: { remote: string; target: string };
  try {
    upstream = await pushDetails(root, branch);
  } catch (error) {
    throw new Error(
      `Release ${tag} is prepared at ${commit}; configure the branch upstream before pushing.`,
      {
        cause: error,
      },
    );
  }
  const pushArgs = [
    "push",
    "--atomic",
    upstream.remote,
    `${commit}:${upstream.target}`,
    `refs/tags/${tag}`,
  ];
  const recovery = `Release ${tag} is prepared at ${commit}. Inspect the commit and tag before pushing. To push later, run git with these arguments: ${pushArgs.map((arg) => JSON.stringify(arg)).join(" ")}`;
  const confirmation = (await ask(`Push ${branch} and ${tag} to ${upstream.remote}? [y/N]: `))
    .trim()
    .toLowerCase();
  if (confirmation !== "y" && confirmation !== "yes") {
    report(recovery);
    return;
  }
  try {
    await gitInteractive(root, pushArgs);
  } catch (error) {
    throw new Error(`${recovery}\nThe push failed; no force-push was attempted.`, { cause: error });
  }
  report(`Pushed ${tag} and ${branch} to ${upstream.remote}.`);
}
