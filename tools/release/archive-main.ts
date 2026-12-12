import { inspectArchive } from "./archive";
import { inspectionBuildPaths } from "./inspect";

const [archive, flag, base, full, ...extra] = Bun.argv.slice(2);
if (
  !archive ||
  extra.length ||
  (flag !== undefined && (flag !== "--delta" || !base || !full)) ||
  (flag === undefined && (base !== undefined || full !== undefined))
) {
  throw new Error("Usage: bun tools\\release\\archive-main.ts <archive> [--delta <base> <full>]");
}
const delta = base && full ? { base, full } : undefined;
await inspectArchive(archive, inspectionBuildPaths(), delta);
