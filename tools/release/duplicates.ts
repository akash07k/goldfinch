import { githubReleaseHost, gh, selectReleaseRepository } from "./github";

type ExistingRelease = {
  id: number;
  draft: boolean;
  name: string | null;
  body: string | null;
  prerelease: boolean;
  target: string;
  updatedAt: string;
  assets: { id: number; name: string; size: number; digest: string | null; updatedAt: string }[];
};

export type DuplicateRelease = {
  repository: string;
  tag: string;
  localTag: string | null;
  remoteTag: string | null;
  release: ExistingRelease | null;
};

async function localTag(root: string, tag: string) {
  const child = Bun.spawn(["git", "rev-parse", "--quiet", "--verify", `refs/tags/${tag}`], {
    cwd: root,
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const [output, error, status] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (status === 1) return null;
  if (status !== 0) throw new Error(`Cannot inspect local tag: ${error.trim()}`);
  return output.trim();
}

function existingRelease(value: unknown, tag: string): ExistingRelease | null {
  if (value === undefined) return null;
  if (
    typeof value !== "object" ||
    value === null ||
    !("id" in value) ||
    typeof value.id !== "number" ||
    !Number.isSafeInteger(value.id) ||
    value.id <= 0 ||
    !("tag_name" in value) ||
    value.tag_name !== tag ||
    !("draft" in value) ||
    typeof value.draft !== "boolean" ||
    !("name" in value) ||
    (value.name !== null && typeof value.name !== "string") ||
    !("body" in value) ||
    (value.body !== null && typeof value.body !== "string") ||
    !("prerelease" in value) ||
    typeof value.prerelease !== "boolean" ||
    !("target_commitish" in value) ||
    typeof value.target_commitish !== "string" ||
    !("updated_at" in value) ||
    typeof value.updated_at !== "string" ||
    !("assets" in value) ||
    !Array.isArray(value.assets)
  ) {
    throw new Error("Invalid GitHub release response.");
  }
  const assets = value.assets.map((asset: unknown) => {
    if (
      typeof asset !== "object" ||
      asset === null ||
      !("id" in asset) ||
      typeof asset.id !== "number" ||
      !Number.isSafeInteger(asset.id) ||
      asset.id <= 0 ||
      !("name" in asset) ||
      typeof asset.name !== "string" ||
      !("size" in asset) ||
      typeof asset.size !== "number" ||
      !Number.isSafeInteger(asset.size) ||
      asset.size < 0 ||
      !("digest" in asset) ||
      (asset.digest !== null && typeof asset.digest !== "string") ||
      !("updated_at" in asset) ||
      typeof asset.updated_at !== "string"
    ) {
      throw new Error("Invalid GitHub release asset response.");
    }
    return {
      id: asset.id,
      name: asset.name,
      size: asset.size,
      digest: asset.digest,
      updatedAt: asset.updated_at,
    };
  });
  return {
    id: value.id,
    draft: value.draft,
    name: value.name,
    body: value.body,
    prerelease: value.prerelease,
    target: value.target_commitish,
    updatedAt: value.updated_at,
    assets: assets.sort((a, b) => a.id - b.id),
  };
}

export async function inspectDuplicate(root: string, remote: string, tag: string) {
  const repository = await selectReleaseRepository(root, remote);
  const refs: unknown = JSON.parse(
    await gh("api", `repos/{owner}/{repo}/git/matching-refs/tags/${encodeURIComponent(tag)}`),
  );
  if (!Array.isArray(refs)) throw new Error("Invalid GitHub tag response.");
  if (
    refs.some(
      (ref: unknown) =>
        typeof ref !== "object" || ref === null || !("ref" in ref) || typeof ref.ref !== "string",
    )
  ) {
    throw new Error("Invalid GitHub tag response.");
  }
  const matches = refs.filter(
    (ref: unknown) =>
      typeof ref === "object" && ref !== null && "ref" in ref && ref.ref === `refs/tags/${tag}`,
  );
  if (matches.length > 1) throw new Error("Multiple matching remote tag references.");
  let remoteTag: string | null = null;
  if (matches.length) {
    const ref: unknown = matches[0];
    if (
      typeof ref !== "object" ||
      ref === null ||
      !("object" in ref) ||
      typeof ref.object !== "object" ||
      ref.object === null ||
      !("sha" in ref.object) ||
      typeof ref.object.sha !== "string" ||
      !/^[0-9a-f]{40,64}$/i.test(ref.object.sha)
    ) {
      throw new Error("Invalid GitHub tag reference.");
    }
    remoteTag = ref.object.sha;
  }
  return {
    repository,
    tag,
    localTag: await localTag(root, tag),
    remoteTag,
    release: existingRelease(await githubReleaseHost.find(tag), tag),
  };
}

async function requireIdle(tag: string) {
  const query = "repos/{owner}/{repo}/actions/runs?per_page=100";
  const pages: unknown = JSON.parse(await gh("api", query, "--paginate", "--slurp"));
  if (!Array.isArray(pages)) throw new Error("Invalid GitHub Actions workflow runs response.");
  for (const page of pages) {
    if (
      typeof page !== "object" ||
      page === null ||
      !("workflow_runs" in page) ||
      !Array.isArray(page.workflow_runs)
    ) {
      throw new Error("Invalid GitHub Actions workflow runs response.");
    }
    for (const run of page.workflow_runs) {
      if (
        typeof run !== "object" ||
        run === null ||
        !("path" in run) ||
        typeof run.path !== "string" ||
        !("event" in run) ||
        typeof run.event !== "string" ||
        !("status" in run) ||
        typeof run.status !== "string"
      ) {
        throw new Error("Invalid GitHub Actions workflow run response.");
      }
      const releaseRun = run.path === ".github/workflows/release.yml" && run.event === "push";
      const dispatchedChecks =
        run.path === ".github/workflows/ci.yml" && run.event === "workflow_dispatch";
      if ((releaseRun || dispatchedChecks) && run.status !== "completed") {
        if (!("head_branch" in run) || typeof run.head_branch !== "string") {
          throw new Error("Cannot identify the ref of an active release workflow.");
        }
        if (run.head_branch === tag) {
          throw new Error(`A release workflow for ${tag} is still active; wait for it to finish.`);
        }
      }
    }
  }
}

export async function removeDuplicate(
  root: string,
  remote: string,
  state: DuplicateRelease,
  ask: (message: string) => Promise<string>,
  report: (message: string) => void,
  verify: () => Promise<void>,
) {
  const release = state.release
    ? `${state.release.draft ? "draft" : "published"} release ${state.release.id}; assets: ${state.release.assets.map((asset) => asset.name).join(", ") || "(none)"}`
    : "no GitHub release";
  report(
    `Existing ${state.tag} in ${state.repository}: local tag ${state.localTag ?? "(none)"}, remote tag ${state.remoteTag ?? "(none)"}, ${release}. Published release assets and links will be removed; downloaded copies are unaffected.`,
  );
  if (
    (await ask(`Type DELETE ${state.tag} to delete the listed release and tags: `)).trim() !==
    `DELETE ${state.tag}`
  ) {
    report("Duplicate release deletion cancelled; nothing was deleted.");
    return false;
  }
  const current = await inspectDuplicate(root, remote, state.tag);
  if (JSON.stringify(current) !== JSON.stringify(state)) {
    throw new Error(
      "The release or tags changed while awaiting confirmation; nothing was deleted.",
    );
  }
  await requireIdle(state.tag);
  await verify();
  try {
    if (state.release) {
      await gh("api", `repos/{owner}/{repo}/releases/${state.release.id}`, "--method", "DELETE");
      report(`Deleted the GitHub release for ${state.tag}.`);
    }
    if (state.remoteTag) {
      const current = await inspectDuplicate(root, remote, state.tag);
      if (
        current.repository !== state.repository ||
        current.remoteTag !== state.remoteTag ||
        current.localTag !== state.localTag ||
        current.release !== null
      ) {
        throw new Error("The release or tags changed during deletion.");
      }
      await gh(
        "api",
        `repos/{owner}/{repo}/git/refs/tags/${encodeURIComponent(state.tag)}`,
        "--method",
        "DELETE",
      );
      report(`Deleted the remote tag ${state.tag}.`);
    }
    if (state.localTag) {
      if ((await localTag(root, state.tag)) !== state.localTag) {
        throw new Error("The local tag changed during deletion.");
      }
      const child = Bun.spawn(["git", "tag", "--delete", state.tag], {
        cwd: root,
        stdin: "ignore",
        stdout: "inherit",
        stderr: "inherit",
      });
      if ((await child.exited) !== 0) throw new Error("Deleting the local tag failed.");
      report(`Deleted the local tag ${state.tag}.`);
    }
  } catch (cause) {
    throw new Error(
      `Deletion was incomplete; inspect ${state.tag} and its release before retrying.`,
      {
        cause,
      },
    );
  }
  return true;
}

export const githubDuplicates = { inspect: inspectDuplicate, remove: removeDuplicate };
