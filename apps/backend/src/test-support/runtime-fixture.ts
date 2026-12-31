import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import type { ParentControl } from "contracts";
import { testTempRoot } from "./temp";

export function createRuntimeFixture() {
  const roots: string[] = [];

  async function create(): Promise<Extract<ParentControl, { type: "start" }>> {
    const root = await mkdtemp(join(testTempRoot(), "goldfinch-runtime-test-"));
    roots.push(root);
    const runDirectory = join(root, "logs");
    await mkdir(runDirectory);
    return {
      type: "start",
      dataRoot: join(root, "data"),
      runDirectory,
      runId: "test-run",
      soundsDirectory: join(root, "sounds"),
      appVersion: "0.1.0",
    };
  }

  async function cleanup() {
    for (const root of roots.splice(0)) await rm(root, { recursive: true });
  }

  return { create, cleanup };
}
