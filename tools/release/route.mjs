import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";

const {
  GITHUB_REF: ref,
  GITHUB_REF_NAME: tag,
  GITHUB_SHA: sha,
  GITHUB_OUTPUT: output,
} = process.env;
if (!tag || ref !== `refs/tags/${tag}` || !sha || !output) {
  throw new Error("A release tag, triggering commit, and GitHub Actions output are required.");
}
const git = (...args) => execFileSync("git", args, { encoding: "utf8", windowsHide: true }).trim();
git("fetch", "--quiet", "--no-tags", "--force", "origin", `+${ref}:${ref}`);
if (git("rev-parse", "--verify", `${ref}^{commit}`) !== sha) {
  throw new Error("The release tag no longer points to the triggering commit.");
}
const type = git("cat-file", "-t", ref);
const subject = git("for-each-ref", "--format=%(contents:subject)", ref);
const local = type === "tag" && subject === `Release ${tag} [local]`;
appendFileSync(output, `hosted=${!local}\n`);
