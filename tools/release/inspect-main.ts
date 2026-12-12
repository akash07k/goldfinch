import { inspectArtifact, inspectionBuildPaths } from "./inspect";

const [directory, ...extra] = Bun.argv.slice(2);
if (!directory || extra.length) {
  throw new Error("Usage: bun tools\\release\\inspect-main.ts <extracted-directory>");
}
await inspectArtifact(directory, inspectionBuildPaths());
