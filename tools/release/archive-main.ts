import { inspectArchive } from "./archive";
import { inspectionBuildPaths } from "./inspect";

const [archive, ...options] = Bun.argv.slice(2);
const hostedRunner = options[0] === "--hosted-runner";
const [flag, base, full, ...extra] = hostedRunner ? options.slice(1) : options;
if (
  !archive ||
  extra.length ||
  (flag !== undefined && (flag !== "--delta" || !base || !full)) ||
  (flag === undefined && (base !== undefined || full !== undefined))
) {
  throw new Error(
    "Usage: bun tools\\release\\archive-main.ts <archive> [--hosted-runner] [--delta <base> <full>]",
  );
}
const delta = base && full ? { base, full } : undefined;
await inspectArchive(archive, inspectionBuildPaths(hostedRunner), delta);
