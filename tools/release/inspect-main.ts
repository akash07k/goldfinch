import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { inspectArtifact } from "./inspect";

const [directory, ...extra] = Bun.argv.slice(2);
if (!directory || extra.length) {
  throw new Error("Usage: bun tools\\release\\inspect-main.ts <extracted-directory>");
}
await inspectArtifact(directory, [
  process.cwd(),
  homedir(),
  join(tmpdir(), "goldfinch-"),
  ...[process.env.CARGO_HOME, process.env.RUSTUP_HOME]
    .filter((path): path is string => Boolean(path))
    .map((path) => resolve(path)),
]);
