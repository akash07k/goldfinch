import type { ReleaseHost } from "./publish";

export async function gh(...args: string[]) {
  const child = Bun.spawn(["gh", ...args], {
    // Without `env`, the child gets the startup environment and misses a later GH_REPO.
    env: process.env,
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const [output, error, status] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (status !== 0) throw new Error(`gh ${args[0]} failed (${status}): ${error.trim()}`);
  return output;
}

export async function selectReleaseRepository(root: string, remote: string) {
  const child = Bun.spawn(["git", "remote", "get-url", "--push", "--all", remote], {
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
  if (status !== 0) throw new Error(`Cannot determine the push destination: ${error.trim()}`);
  const destinations = output.trim().split(/\r?\n/);
  if (destinations.length !== 1 || !destinations[0]) {
    throw new Error("Local releases require exactly one GitHub push destination.");
  }
  let destination = destinations[0];
  if (/^https?:\/\//i.test(destination)) {
    const url = new URL(destination);
    url.username = "";
    url.password = "";
    url.search = "";
    url.hash = "";
    destination = url.toString();
  }
  const info: unknown = JSON.parse(
    await gh("repo", "view", destination, "--json", "nameWithOwner,url"),
  );
  if (
    typeof info !== "object" ||
    info === null ||
    !("nameWithOwner" in info) ||
    typeof info.nameWithOwner !== "string" ||
    !("url" in info) ||
    typeof info.url !== "string"
  ) {
    throw new Error("GitHub CLI did not identify the push destination.");
  }
  const url = new URL(info.url);
  if (url.protocol !== "https:" || !/^[^/]+\/[^/]+$/.test(info.nameWithOwner)) {
    throw new Error("GitHub CLI returned an invalid release repository.");
  }
  process.env.GH_REPO = `${url.hostname}/${info.nameWithOwner}`;
  return process.env.GH_REPO;
}

export const githubReleaseHost: ReleaseHost = {
  async find(tag) {
    const pages: unknown = JSON.parse(
      await gh("api", "repos/{owner}/{repo}/releases?per_page=100", "--paginate", "--slurp"),
    );
    if (!Array.isArray(pages) || !pages.every(Array.isArray)) {
      throw new Error("Invalid GitHub releases response.");
    }
    const matches: unknown[] = [];
    for (const page of pages) {
      for (const release of page) {
        if (
          typeof release !== "object" ||
          release === null ||
          Array.isArray(release) ||
          typeof release.tag_name !== "string"
        ) {
          throw new Error("Invalid GitHub releases response.");
        }
        if (release.tag_name === tag) matches.push(release);
      }
    }
    if (matches.length > 1) throw new Error(`More than one GitHub release has tag ${tag}.`);
    return matches[0];
  },
  async create(tag, prerelease, notesFile) {
    await gh("api", `repos/{owner}/{repo}/git/ref/tags/${encodeURIComponent(tag)}`);
    return JSON.parse(
      await gh(
        "api",
        "repos/{owner}/{repo}/releases",
        "--method",
        "POST",
        "-f",
        `tag_name=${tag}`,
        "-f",
        `name=${tag}`,
        "-F",
        "draft=true",
        "-F",
        `prerelease=${prerelease}`,
        "-F",
        `body=@${notesFile}`,
      ),
    );
  },
  async read(id) {
    return JSON.parse(await gh("api", `repos/{owner}/{repo}/releases/${id}`));
  },
  async upload(tag, path) {
    await gh("release", "upload", tag, path);
  },
  async download(tag, name, directory) {
    if (/[*?[\]]/.test(name)) throw new Error("A release asset name contains a glob character.");
    await gh("release", "download", tag, "--pattern", name, "--dir", directory);
  },
  async deleteAsset(id) {
    await gh("api", `repos/{owner}/{repo}/releases/assets/${id}`, "--method", "DELETE");
  },
  async publish(tag) {
    await gh("release", "edit", tag, "--draft=false", "--verify-tag");
  },
};
