import { selectPredecessor } from "./predecessor";

const [version, ...extra] = Bun.argv.slice(2);
if (!version || extra.length) {
  throw new Error("Usage: bun tools\\release\\predecessor-main.ts <version>");
}
const pages: unknown = JSON.parse(await Bun.stdin.text());
console.log(JSON.stringify(selectPredecessor(pages, version) ?? null));
