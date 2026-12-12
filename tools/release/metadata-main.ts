import { resolve } from "node:path";
import { releaseMetadata } from "./metadata";

const [tag, ...extra] = Bun.argv.slice(2);
if (!tag || extra.length) {
  throw new Error("Usage: bun tools\\release\\metadata-main.ts <release-tag>");
}
const root = resolve(import.meta.dir, "..", "..");
console.log(JSON.stringify(await releaseMetadata(root, tag)));
