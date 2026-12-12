import { afterEach, it } from "bun:test";
import { rejects } from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspectArtifact } from "./inspect";

const fixtures: string[] = [];

afterEach(async () => {
  for (const root of fixtures.splice(0)) await rm(root, { recursive: true, force: true });
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "goldfinch-release-inspect-"));
  fixtures.push(root);
  return root;
}

it("accepts a clean extracted artifact and rejects known paths in binary contents", async () => {
  const root = await fixture();
  await writeFile(join(root, "app.exe"), "clean");
  await inspectArtifact(root, ["C:\\runner\\workspace"]);

  await writeFile(
    join(root, "app.exe"),
    Buffer.concat([Buffer.alloc(1024 * 1024 - 3), Buffer.from("C:/runner/workspace/private")]),
  );
  await rejects(inspectArtifact(root, ["C:\\runner\\workspace"]), /build path/);

  await writeFile(join(root, "app.exe"), Buffer.from("C:\\runner\\workspace\\file", "utf16le"));
  await rejects(inspectArtifact(root, ["C:\\runner\\workspace"]), /build path/);

  await writeFile(join(root, "app.exe"), "C:\\\\runnér\\\\workspace\\\\file");
  await rejects(inspectArtifact(root, ["C:\\Runnér\\workspace"]), /build path/);
});

it("rejects private-file indicators and reports inspection errors", async () => {
  const root = await fixture();
  await mkdir(join(root, ".stepgate"));
  await writeFile(join(root, ".stepgate", "spec.md"), "private");
  await rejects(inspectArtifact(root, ["C:\\runner\\workspace"]), /private/);
  await rejects(inspectArtifact(join(root, "missing"), ["C:\\runner\\workspace"]));
});

it("does not mistake an uninspected nested archive or delta for a clean artifact", async () => {
  const root = await fixture();
  await writeFile(join(root, "nested.zip"), "opaque");
  await rejects(inspectArtifact(root, ["C:\\runner\\workspace"]), /uninspected/);
});
