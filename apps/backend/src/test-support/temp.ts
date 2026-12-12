import { mkdirSync } from "node:fs";
import { resolve } from "node:path";

export function testTempRoot() {
  const root = resolve(import.meta.dir, "..", "..", "..", "..", "..", "temp", "goldfinch");
  mkdirSync(root, { recursive: true });
  return root;
}
