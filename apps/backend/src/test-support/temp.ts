import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export function testTempRoot() {
  const root = join(tmpdir(), "goldfinch");
  mkdirSync(root, { recursive: true });
  return root;
}
