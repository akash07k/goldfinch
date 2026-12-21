import { githubReleaseHost, selectReleaseRepository } from "./github";
import { waitForHostedChecks } from "./checks";
import { withLocalAssets } from "./local-build";
import { publishRelease } from "./publish";
import { pushLocalRelease, verifyPushedLocalRelease, type PreparedRelease } from "./release";
import { parseArgs } from "node:util";

type LocalOptions = { wslChecks: boolean };

type Assets = {
  metadata: { version: string; prerelease: boolean; notes: string };
  paths: string[];
};

type Operations = {
  repository: (root: string, remote: string) => Promise<string>;
  build: (
    root: string,
    release: PreparedRelease,
    consume: (assets: Assets) => Promise<void>,
    options: LocalOptions,
  ) => Promise<void>;
  push: (root: string, release: PreparedRelease) => Promise<void>;
  checks: typeof waitForHostedChecks;
  verifyTag: typeof verifyPushedLocalRelease;
  publish: typeof publishRelease;
};

const operations: Operations = {
  repository: selectReleaseRepository,
  build: withLocalAssets,
  push: pushLocalRelease,
  checks: waitForHostedChecks,
  verifyTag: verifyPushedLocalRelease,
  publish: publishRelease,
};

export function localReleaseArguments(arguments_: string[]) {
  const args = arguments_[0] === "--" ? arguments_.slice(1) : arguments_;
  const { values } = parseArgs({
    args,
    strict: true,
    options: { resume: { type: "string" }, "wsl-checks": { type: "boolean" } },
  });
  if (values.resume === "") throw new Error("--resume requires a release tag.");
  return { tag: values.resume, wslChecks: values["wsl-checks"] ?? false };
}

export async function publishLocalRelease(
  root: string,
  release: PreparedRelease,
  ask: (message: string) => Promise<string>,
  report: (message: string) => void,
  options: LocalOptions,
  actions: Operations = operations,
) {
  const recovery = `Inspect ${release.tag} and any draft, then retry with: vp run release:local -- --resume ${release.tag}${options.wslChecks ? " --wsl-checks" : ""}`;
  try {
    const repository = await actions.repository(root, release.remote);
    await actions.build(
      root,
      release,
      async ({ metadata, paths }) => {
        const answer = (
          await ask(
            `Push ${release.branch} and ${release.tag} to ${release.remote}, wait for hosted checks, then publish to ${repository}? [y/N]: `,
          )
        )
          .trim()
          .toLowerCase();
        if (answer !== "y" && answer !== "yes") {
          report(`No push or publication was attempted. ${recovery}`);
          return;
        }
        if ((await actions.repository(root, release.remote)) !== repository) {
          throw new Error("The GitHub push destination changed during the local build.");
        }
        await actions.push(root, release);
        await actions.verifyTag(root, release);
        await actions.checks(release);
        if ((await actions.repository(root, release.remote)) !== repository) {
          throw new Error("The GitHub push destination changed while waiting for hosted checks.");
        }
        await actions.verifyTag(root, release);
        const verifyRelease = async () => {
          if ((await actions.repository(root, release.remote)) !== repository) {
            throw new Error("The GitHub push destination changed during publication.");
          }
          await actions.verifyTag(root, release);
        };
        await actions.publish(
          githubReleaseHost,
          { tag: release.tag, prerelease: metadata.prerelease, notes: metadata.notes },
          paths,
          async (conflicts) =>
            (
              await ask(
                `Replace these existing draft assets for ${release.tag}: ${conflicts.join(", ")}? The existing assets will be deleted. Type REPLACE ${release.tag} to confirm: `,
              )
            ).trim() === `REPLACE ${release.tag}`,
          verifyRelease,
        );
        report(`Published ${release.tag} to ${repository}.`);
      },
      options,
    );
  } catch (error) {
    throw new Error(`Local release failed. ${recovery} No force-push was attempted.`, {
      cause: error,
    });
  }
}
