import { inspectArtifact, inspectionBuildPaths } from "./inspect";

const [directory, flag, ...extra] = Bun.argv.slice(2);
if (!directory || extra.length || (flag !== undefined && flag !== "--hosted-runner")) {
  throw new Error(
    "Usage: bun tools\\release\\inspect-main.ts <extracted-directory> [--hosted-runner]",
  );
}
await inspectArtifact(directory, inspectionBuildPaths(flag === "--hosted-runner"));
