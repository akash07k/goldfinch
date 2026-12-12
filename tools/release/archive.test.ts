import { afterEach, it } from "bun:test";
import { rejects } from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspectArchive } from "./archive";

const fixtures: string[] = [];

afterEach(async () => {
  for (const root of fixtures.splice(0)) await rm(root, { recursive: true, force: true });
});

it("inspects archive contents and fails for leaks and corrupt archives", async () => {
  const root = await mkdtemp(join(tmpdir(), "goldfinch-archive-test-"));
  fixtures.push(root);
  const content = join(root, "content");
  const archive = join(root, "package.tar.gz");
  await mkdir(content);
  await writeFile(join(content, "app"), "clean");

  async function pack() {
    const process = Bun.spawn(["tar", "-czf", archive, "-C", content, "."], {
      stdout: "ignore",
      stderr: "pipe",
    });
    const error = await new Response(process.stderr).text();
    if ((await process.exited) !== 0) throw new Error(error);
  }
  await pack();
  await inspectArchive(archive, ["C:\\runner\\workspace"]);

  await writeFile(join(content, "app"), "C:\\runner\\workspace\\file");
  await pack();
  await rejects(inspectArchive(archive, ["C:\\runner\\workspace"]), /build path/);
  await writeFile(archive, "not an archive");
  await rejects(inspectArchive(archive, ["C:\\runner\\workspace"]), /tar failed/);
});
