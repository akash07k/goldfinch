import { afterEach, it } from "bun:test";
import { rejects, throws } from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, parse } from "node:path";
import { testTempRoot } from "../test-temp";
import { inspectArtifact, inspectionBuildPaths } from "./inspect";

const fixtures: string[] = [];

afterEach(async () => {
  for (const root of fixtures.splice(0)) await rm(root, { recursive: true, force: true });
});

async function fixture() {
  const root = await mkdtemp(join(testTempRoot(), "goldfinch-release-inspect-"));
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

it("allows hosted runner paths without allowing checkout, temporary, or local paths", async () => {
  const root = await fixture();
  const artifact = join(root, "app.exe");
  const names = [
    "GITHUB_ACTIONS",
    "RUNNER_ENVIRONMENT",
    "CARGO_HOME",
    "RUSTUP_HOME",
    "CARGO_TARGET_DIR",
  ] as const;
  const previous = names.map((name) => process.env[name]);
  const home = homedir();
  try {
    process.env.GITHUB_ACTIONS = "true";
    process.env.RUNNER_ENVIRONMENT = "github-hosted";
    process.env.CARGO_HOME = join(home, ".cargo");
    process.env.RUSTUP_HOME = join(home, ".rustup");

    for (const path of [
      join(home, "hosted-build"),
      process.env.CARGO_HOME,
      process.env.RUSTUP_HOME,
    ]) {
      await writeFile(artifact, path);
      await inspectArtifact(root, inspectionBuildPaths(true));
      await rejects(inspectArtifact(root, inspectionBuildPaths()), /build path/);
    }

    for (const path of [process.cwd(), join(tmpdir(), "goldfinch-build")]) {
      await writeFile(artifact, path);
      await rejects(inspectArtifact(root, inspectionBuildPaths(true)), /build path/);
    }

    process.env.CARGO_HOME = join(parse(home).root, "goldfinch-external-cargo");
    await writeFile(artifact, process.env.CARGO_HOME);
    await rejects(inspectArtifact(root, inspectionBuildPaths(true)), /build path/);

    process.env.CARGO_TARGET_DIR = join(parse(home).root, "goldfinch-external-target");
    await writeFile(artifact, process.env.CARGO_TARGET_DIR);
    await rejects(inspectArtifact(root, inspectionBuildPaths()), /build path/);
    await rejects(inspectArtifact(root, inspectionBuildPaths(true)), /build path/);

    await writeFile(artifact, "clean");
    await mkdir(join(root, ".stepgate"));
    await rejects(inspectArtifact(root, inspectionBuildPaths(true)), /private/);

    process.env.RUNNER_ENVIRONMENT = "self-hosted";
    throws(() => inspectionBuildPaths(true), /GitHub-hosted/);
    process.env.RUNNER_ENVIRONMENT = "github-hosted";
    delete process.env.GITHUB_ACTIONS;
    throws(() => inspectionBuildPaths(true), /GitHub-hosted/);
  } finally {
    names.forEach((name, index) => {
      const value = previous[index];
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    });
  }
});
