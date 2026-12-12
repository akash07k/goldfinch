import type { ReleaseHost } from "./publish";

async function gh(...args: string[]) {
  const child = Bun.spawn(["gh", ...args], { stdout: "pipe", stderr: "pipe" });
  const [output, error, status] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (status !== 0) throw new Error(`gh ${args[0]} failed (${status}): ${error.trim()}`);
  return output;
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
    await gh("release", "upload", tag, path, "--clobber");
  },
  async download(tag, name, directory) {
    if (/[*?[\]]/.test(name)) throw new Error("A release asset name contains a glob character.");
    await gh("release", "download", tag, "--pattern", name, "--dir", directory);
  },
  async publish(tag) {
    await gh("release", "edit", tag, "--draft=false", "--verify-tag");
  },
};
