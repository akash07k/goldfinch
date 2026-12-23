import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { readAppVersion } from "../portable/workspace";
import { prepareVersionFiles } from "./files";
import type { githubDuplicates } from "./duplicates";
import {
  appendDraftNotes,
  parseVersion,
  prepareChangelog,
  suggestVersion,
  versionFromTag,
} from "./notes";
import { releaseGitEnvironment } from "./git-environment";

type Prompt = (message: string) => Promise<string>;
type Report = (message: string) => void;

export type PreparedRelease = {
  tag: string;
  commit: string;
  branch: string;
  remote: string;
  target: string;
};

export function localTagSubject(tag: string) {
  return `Release ${tag} [local]`;
}

const releasePaths = [
  join("apps", "desktop", "src-tauri", "Cargo.toml"),
  "Cargo.lock",
  "CHANGELOG.md",
];

async function git(root: string, args: string[], allowMissing = false) {
  const child = Bun.spawn(["git", "--no-pager", ...args], {
    cwd: root,
    env: releaseGitEnvironment(),
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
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
    env: releaseGitEnvironment(),
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
  });
  const status = await child.exited;
  if (status !== 0) throw new Error(`git ${args[0]} failed with exit code ${status}.`);
}

async function latestTags(root: string) {
  const output = await git(root, ["tag", "--merged", "HEAD", "--list", "v*"]);
  const tags = output
    .split("\n")
    .map((tag) => ({ tag: tag.trim(), version: versionFromTag(tag.trim()) }))
    .filter((entry): entry is { tag: string; version: string } => entry.version !== undefined)
    .sort((left, right) => Bun.semver.order(right.version, left.version));
  return { latest: tags[0], stable: tags.find((entry) => !parseVersion(entry.version).prerelease) };
}

export async function draftReleaseNotes(root: string, ask: Prompt) {
  const { stable } = await latestTags(root);
  if (!stable) {
    return "No merged stable release tag found. Keep the existing Unreleased notes for the first release.";
  }

  const history = await git(root, ["log", "--reverse", "--format=%s", `${stable.tag}..HEAD`]);
  const features: string[] = [];
  const fixes: string[] = [];
  for (const subject of history.split("\n")) {
    const type = /^(feat|fix)(?:\([^\r\n)]+\))?!?:\s+\S/i.exec(subject)?.[1]?.toLowerCase();
    if (type === "feat") features.push(`- ${subject}`);
    if (type === "fix") fixes.push(`- ${subject}`);
  }
  const sections = [
    features.length ? `### Features\n\n${features.join("\n")}` : "",
    fixes.length ? `### Fixes\n\n${fixes.join("\n")}` : "",
  ].filter(Boolean);
  if (!sections.length) return `No feat or fix commits found since ${stable.tag}.`;
  const path = join(root, "CHANGELOG.md");
  const before = await readFile(path, "utf8");
  const draft = appendDraftNotes(before, sections.join("\n\n"));
  if (draft.hasNotes) {
    const answer = (
      await ask(
        "Unreleased already has notes. Append the draft? This may duplicate entries. [y/N]: ",
      )
    )
      .trim()
      .toLowerCase();
    if (answer !== "y" && answer !== "yes") return "Draft not added; the changelog is unchanged.";
  }
  if ((await readFile(path, "utf8")) !== before) {
    throw new Error("CHANGELOG.md changed while preparing draft notes.");
  }
  await writeFile(path, draft.changelog);
  return `Draft notes since ${stable.tag} added to CHANGELOG.md. Review and edit them before release.`;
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

async function releaseFileState(root: string) {
  if (
    await git(root, [
      "status",
      "--porcelain=v1",
      "--untracked-files=all",
      "--",
      ...releasePaths.slice(0, 2),
    ])
  ) {
    throw new Error("Commit or save changes to the version files before preparing a release.");
  }
  const [staged, unstaged, status, index] = await Promise.all([
    git(root, ["diff", "--cached", "--name-only", "--", "CHANGELOG.md"]),
    git(root, ["diff", "--name-only", "--", "CHANGELOG.md"]),
    git(root, ["status", "--porcelain=v1", "--untracked-files=all", "--", "CHANGELOG.md"]),
    git(root, ["ls-files", "--stage", "--", "CHANGELOG.md"]),
  ]);
  if (staged && !index) {
    throw new Error("CHANGELOG.md is staged for deletion; reconcile it before releasing.");
  }
  if (staged && unstaged) {
    throw new Error("CHANGELOG.md has both staged and unstaged changes; reconcile them first.");
  }
  return { status, index };
}

export async function prepareRelease(
  root: string,
  ask: Prompt,
  report: Report,
  options: { local?: boolean; duplicates?: typeof githubDuplicates } = {},
) {
  const branch = await git(root, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  if (!branch) throw new Error("A checked-out branch is required to prepare a release.");
  const head = await git(root, ["rev-parse", "HEAD"]);
  const initialState = await releaseFileState(root);
  const contents = await Promise.all(
    releasePaths.map((path) => readFile(join(root, path), "utf8")),
  );
  const requireUnchanged = async () => {
    const [currentBranch, currentHead] = await Promise.all([
      git(root, ["symbolic-ref", "--quiet", "--short", "HEAD"], true),
      git(root, ["rev-parse", "HEAD"]),
    ]);
    if (currentBranch !== branch || currentHead !== head) {
      throw new Error("Branch or HEAD changed while preparing the release.");
    }
    const state = await releaseFileState(root);
    const current = await Promise.all(
      releasePaths.map((path) => readFile(join(root, path), "utf8")),
    );
    if (
      state.status !== initialState.status ||
      state.index !== initialState.index ||
      current.some((text, index) => text !== contents[index])
    ) {
      throw new Error("Release files or the changelog index changed while preparing the release.");
    }
  };

  const current = await readAppVersion(root);
  parseVersion(current);
  const { suggestion, latest, stable } = await suggested(root, current);
  const answer = (await ask(`Release version [${suggestion}]: `)).trim();
  const version = answer || suggestion;
  parseVersion(version);
  const tag = `v${version}`;
  const upstreamBefore = options.duplicates ? await pushDetails(root, branch) : undefined;
  const duplicate =
    upstreamBefore && options.duplicates
      ? await options.duplicates.inspect(root, upstreamBefore.remote, tag)
      : undefined;
  const replacing = Boolean(
    duplicate && (duplicate.localTag || duplicate.remoteTag || duplicate.release),
  );
  if (
    latest &&
    (Bun.semver.order(version, latest.version) < 0 ||
      (Bun.semver.order(version, latest.version) === 0 && !replacing))
  ) {
    throw new Error(`Version ${version} must be newer than release tag ${latest.tag}.`);
  }
  if (!options.duplicates && (await git(root, ["tag", "--list", tag]))) {
    throw new Error(`Tag ${tag} already exists.`);
  }

  await requireUnchanged();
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
    replacing || (!stable && (version === current || version === previewStable)),
  );
  if (!notes.notes.trim()) {
    throw new Error("Add release notes to CHANGELOG.md before preparing a release.");
  }
  const updated = [versions.manifest, versions.lock, notes.changelog];
  const unchanged =
    !initialState.status && updated.every((text, index) => text === contents[index]);
  if (unchanged && latest && !replacing) {
    throw new Error("The release has no version or changelog changes to commit.");
  }
  report(`Preparing ${tag} with these release notes:\n${notes.notes}`);
  const confirmation = (
    await ask(`Create the release commit and ${tag}, including changelog changes? [y/N]: `)
  )
    .trim()
    .toLowerCase();
  if (confirmation !== "y" && confirmation !== "yes") {
    report("Release preparation cancelled; no release commit or tag was created.");
    return;
  }
  await requireUnchanged();

  if (replacing && duplicate && options.duplicates && upstreamBefore) {
    const removed = await options.duplicates.remove(
      root,
      upstreamBefore.remote,
      duplicate,
      ask,
      report,
      async () => {
        await requireUnchanged();
        const upstream = await pushDetails(root, branch);
        if (
          upstream.remote !== upstreamBefore.remote ||
          upstream.target !== upstreamBefore.target
        ) {
          throw new Error("The branch upstream changed while preparing the release.");
        }
      },
    );
    if (!removed) return;
    await requireUnchanged();
  }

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
      ...(unchanged ? ["--allow-empty"] : []),
      "-m",
      `chore(release): ${tag}${options.local ? " [local]" : ""}`,
      "--",
      ...releasePaths,
    ]);
    await gitInteractive(root, [
      "tag",
      "-m",
      options.local ? localTagSubject(tag) : `Release ${tag}`,
      tag,
    ]);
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
    upstream = upstreamBefore ?? (await pushDetails(root, branch));
  } catch (error) {
    throw new Error(
      `Release ${tag} is prepared at ${commit}; configure the branch upstream before pushing.`,
      {
        cause: error,
      },
    );
  }
  if (options.local) {
    report(`Local release ${tag} is prepared at ${commit}; it has not been pushed or published.`);
    return { tag, commit, branch, ...upstream };
  }
  const pushArgs = [
    "push",
    "--atomic",
    upstream.remote,
    `${commit}:${upstream.target}`,
    `refs/tags/${tag}`,
  ];
  const recovery = `Release ${tag} is prepared at ${commit}. Inspect the commit and tag before pushing. To push later, run git with these arguments: ${pushArgs.map((arg) => JSON.stringify(arg)).join(" ")}`;
  const pushConfirmation = (await ask(`Push ${branch} and ${tag} to ${upstream.remote}? [y/N]: `))
    .trim()
    .toLowerCase();
  if (pushConfirmation !== "y" && pushConfirmation !== "yes") {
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

export async function resumeLocalRelease(root: string, tag: string): Promise<PreparedRelease> {
  if (!versionFromTag(tag)) throw new Error(`Invalid release tag: ${tag}`);
  const branch = await git(root, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  const type = await git(root, ["cat-file", "-t", `refs/tags/${tag}`]);
  const subject = await git(root, [
    "for-each-ref",
    "--format=%(contents:subject)",
    `refs/tags/${tag}`,
  ]);
  if (type !== "tag" || subject !== localTagSubject(tag)) {
    throw new Error(`${tag} is not an annotated local-publication tag.`);
  }
  const commit = await git(root, ["rev-parse", `refs/tags/${tag}^{commit}`]);
  if (
    (await git(root, ["show", "-s", "--format=%s", commit])) !== `chore(release): ${tag} [local]`
  ) {
    throw new Error(`${tag} does not have a local-publication release commit.`);
  }
  if ((await git(root, ["rev-parse", "HEAD"])) !== commit) {
    throw new Error(`${tag} must point to the current branch HEAD.`);
  }
  return { tag, commit, branch, ...(await pushDetails(root, branch)) };
}

export async function requireLocalReleaseRouting(root: string, commit: string) {
  let workflow: string;
  let router: string;
  let checks: string;
  try {
    workflow = await git(root, ["show", `${commit}:.github/workflows/release.yml`]);
    router = await git(root, ["show", `${commit}:tools/release/route.mjs`]);
    checks = await git(root, ["show", `${commit}:.github/workflows/ci.yml`]);
  } catch (error) {
    throw new Error("The tagged revision does not contain the local-release workflow gate.", {
      cause: error,
    });
  }
  const routeJob = workflow.match(/^  route:\n((?: {4}[^\n]*\n|\n)*)/m)?.[1] ?? "";
  // Any checkout version, so that an action upgrade does not block local releases.
  const checkout = /^ {6}- uses: actions\/checkout@v\d+\n {8}with:\n {10}fetch-depth: 0\n/m;
  const route = "run: node tools/release/route.mjs";
  const gate = "needs: [route, checks]\n    if: needs.route.outputs.hosted == 'true'";
  if (
    !checkout.test(routeJob) ||
    !routeJob.includes(route) ||
    workflow.split(gate).length !== 3 ||
    !workflow.includes("checks:\n    uses: ./.github/workflows/ci.yml") ||
    !checks.includes("workflow_call:") ||
    !checks.includes("workflow_dispatch:") ||
    !checks.includes("run: bun --no-install tools\\embedded-test.ts") ||
    !workflow.includes("publish:\n    needs: [windows, linux]") ||
    !router.includes(
      'git("fetch", "--quiet", "--no-tags", "--force", "origin", `+${ref}:${ref}`)',
    ) ||
    !router.includes('git("rev-parse", "--verify", `${ref}^{commit}`) !== sha') ||
    !router.includes('git("show", "-s", "--format=%s", sha)') ||
    !router.includes("subject === `chore(release): ${tag} [local]`") ||
    !router.includes("`hosted=${!local}\\n`")
  ) {
    throw new Error("The tagged revision does not contain the local-release workflow gate.");
  }
}

export async function pushLocalRelease(root: string, prepared: PreparedRelease) {
  const current = await resumeLocalRelease(root, prepared.tag);
  if (
    Object.keys(current).some(
      (key) => current[key as keyof PreparedRelease] !== prepared[key as keyof PreparedRelease],
    )
  ) {
    throw new Error("The release tag, branch, or upstream changed; inspect it before retrying.");
  }
  await requireLocalReleaseRouting(root, prepared.commit);
  const localTag = await git(root, ["rev-parse", `refs/tags/${prepared.tag}`]);
  const remoteTag = await git(root, [
    "ls-remote",
    "--refs",
    prepared.remote,
    `refs/tags/${prepared.tag}`,
  ]);
  if (remoteTag && remoteTag !== `${localTag}\trefs/tags/${prepared.tag}`) {
    throw new Error("The remote release tag differs from the prepared tag.");
  }
  await gitInteractive(root, [
    "push",
    "--atomic",
    prepared.remote,
    `${prepared.commit}:${prepared.target}`,
    `refs/tags/${prepared.tag}`,
  ]);
}

export async function verifyPushedLocalRelease(root: string, prepared: PreparedRelease) {
  const current = await resumeLocalRelease(root, prepared.tag);
  if (
    Object.keys(current).some(
      (key) => current[key as keyof PreparedRelease] !== prepared[key as keyof PreparedRelease],
    )
  ) {
    throw new Error("The release tag, branch, or upstream changed; inspect it before publishing.");
  }
  const localTag = await git(root, ["rev-parse", `refs/tags/${prepared.tag}`]);
  const remoteTag = await git(root, [
    "ls-remote",
    "--refs",
    prepared.remote,
    `refs/tags/${prepared.tag}`,
  ]);
  if (remoteTag !== `${localTag}\trefs/tags/${prepared.tag}`) {
    throw new Error("The remote release tag changed; inspect it before publishing.");
  }
}
