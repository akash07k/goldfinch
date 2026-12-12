import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";

const { GITHUB_REF: ref, GITHUB_REF_NAME: tag, GITHUB_OUTPUT: output } = process.env;
if (!tag || ref !== `refs/tags/${tag}` || !output) {
  throw new Error("A release tag and GitHub Actions output are required.");
}
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
const type = git("cat-file", "-t", ref);
const subject = git("for-each-ref", "--format=%(contents:subject)", ref);
const local = type === "tag" && subject === `Release ${tag} [local]`;
appendFileSync(output, `hosted=${!local}\n`);
