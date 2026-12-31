import { join } from "node:path";

const root = join(import.meta.dir, "..");
const release = (...names: string[]) =>
  names.map((name) => join("tools", "release", `${name}.test.ts`));

export const suites = {
  backend: {
    cwd: join(root, "apps", "backend"),
    batches: [
      ["--parallel=4", "--path-ignore-patterns", "**/runtime/process.test.ts"],
      ["src/runtime/process.test.ts"],
    ],
  },
  tools: {
    cwd: root,
    batches: [
      [
        "--parallel=4",
        join("tools", "native-test.test.ts"),
        join("tools", "test-batches.test.ts"),
        join("tools", "portable", "stage.test.ts"),
        join("tools", "portable", "compile.test.ts"),
        join("tools", "portable", "diagnostics-map.test.ts"),
        join("tools", "portable", "workspace.test.ts"),
        join("tools", "portable", "feed.test.ts"),
        join("tools", "standalone", "stage.test.ts"),
        join("tools", "standalone", "compile.test.ts"),
        ...release(
          "notes",
          "metadata",
          "predecessor",
          "inspect",
          "archive",
          "draft",
          "publish",
          "github",
          "github-publication",
          "checks",
          "assets",
          "files",
          "fixture-process",
          "local-build",
          "local-linux",
          "local",
        ),
      ],
      release("notes-cli", "release-changelog"),
      release("release"),
      release("duplicates", "route"),
    ],
  },
};

// A failed batch must not hide failures in the batches after it.
export async function runBatches(batches: string[][], run: (batch: string[]) => Promise<number>) {
  const failed: number[] = [];
  for (const [index, batch] of batches.entries()) {
    if ((await run(batch)) !== 0) failed.push(index + 1);
  }
  return failed;
}

if (import.meta.main) {
  const name = process.argv[2];
  if (name !== "backend" && name !== "tools") throw new Error("Expected backend or tools.");
  const { cwd, batches } = suites[name];
  const failed = await runBatches(
    batches,
    (batch) =>
      // Bun's 5 s default is too short for process and compile tests on hosted runners.
      Bun.spawn([process.execPath, "--no-install", "test", "--timeout=30000", ...batch], {
        cwd,
        stdin: "inherit",
        stdout: "inherit",
        stderr: "inherit",
      }).exited,
  );
  if (failed.length > 0) {
    console.error(`Failed ${name} test batches: ${failed.join(", ")} of ${batches.length}.`);
    process.exitCode = 1;
  }
}
