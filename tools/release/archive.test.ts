import { afterEach, beforeEach, it } from "bun:test";
import { match, rejects, strictEqual } from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { archiveTar } from "../archive-tar";
import { isolateTestTemp, removeTestDirectory, testTempRoot } from "../test-temp";
import { inspectArchive } from "./archive";

const fixtures: string[] = [];
let restoreTemp: () => void;

beforeEach(() => {
  restoreTemp = isolateTestTemp();
});
afterEach(async () => {
  try {
    for (const root of fixtures.splice(0)) await removeTestDirectory(root);
  } finally {
    restoreTemp();
  }
});

it("inspects archive contents and fails for leaks and corrupt archives", async () => {
  strictEqual(tmpdir(), testTempRoot());
  const root = await mkdtemp(join(testTempRoot(), "goldfinch-archive-test-"));
  fixtures.push(root);
  const content = join(root, "content");
  const archive = join(root, "package.tar.gz");
  await mkdir(content);
  await writeFile(join(content, "app"), "clean");

  async function pack() {
    const process = Bun.spawn([archiveTar(), "-czf", archive, "-C", content, "."], {
      stdout: "ignore",
      stderr: "pipe",
      windowsHide: true,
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

it("uses the hosted policy only when explicitly selected on a GitHub-hosted runner", async () => {
  const root = await mkdtemp(join(testTempRoot(), "goldfinch-archive-test-"));
  fixtures.push(root);
  const content = join(root, "content");
  const archive = join(root, "package.tar.gz");
  await mkdir(content);
  await writeFile(join(content, "app"), join(homedir(), "hosted-build"));
  const pack = Bun.spawn([archiveTar(), "-czf", archive, "-C", content, "."], {
    stdout: "ignore",
    stderr: "pipe",
    windowsHide: true,
  });
  const packError = await new Response(pack.stderr).text();
  strictEqual(await pack.exited, 0, packError);

  async function run(
    args: string[],
    runner: string,
    cwd = globalThis.process.cwd(),
    environment: NodeJS.ProcessEnv = {},
  ) {
    const process = Bun.spawn(
      [
        globalThis.process.execPath,
        "--no-install",
        join(import.meta.dir, "archive-main.ts"),
        archive,
        ...args,
      ],
      {
        cwd,
        env: {
          ...globalThis.process.env,
          GITHUB_ACTIONS: "true",
          RUNNER_ENVIRONMENT: runner,
          ...environment,
        },
        stdout: "ignore",
        stderr: "pipe",
        windowsHide: true,
      },
    );
    const error = await new Response(process.stderr).text();
    return { status: await process.exited, error };
  }

  const local = await run([], "github-hosted");
  strictEqual(local.status, 1);
  match(local.error, /build path/);
  strictEqual((await run(["--hosted-runner"], "github-hosted")).status, 0);
  const directoryInspection = Bun.spawn(
    [
      globalThis.process.execPath,
      "--no-install",
      join(import.meta.dir, "inspect-main.ts"),
      content,
      "--hosted-runner",
    ],
    {
      env: {
        ...globalThis.process.env,
        GITHUB_ACTIONS: "true",
        RUNNER_ENVIRONMENT: "github-hosted",
      },
      stdout: "ignore",
      stderr: "pipe",
      windowsHide: true,
    },
  );
  const directoryError = await new Response(directoryInspection.stderr).text();
  strictEqual(await directoryInspection.exited, 0, directoryError);
  const selfHosted = await run(["--hosted-runner"], "self-hosted");
  strictEqual(selfHosted.status, 1);
  match(selfHosted.error, /GitHub-hosted/);

  const checkout = join(root, "checkout");
  const temporary = join(root, "temporary");
  await mkdir(checkout);
  await mkdir(temporary);
  await writeFile(join(content, "app"), checkout);
  const repack = Bun.spawn([archiveTar(), "-czf", archive, "-C", content, "."], {
    stdout: "ignore",
    stderr: "pipe",
    windowsHide: true,
  });
  const repackError = await new Response(repack.stderr).text();
  strictEqual(await repack.exited, 0, repackError);
  const nested = await run(["--hosted-runner"], "github-hosted", checkout, {
    HOME: root,
    USERPROFILE: root,
    TMPDIR: temporary,
    TEMP: temporary,
    TMP: temporary,
    CARGO_HOME: join(root, ".cargo"),
    RUSTUP_HOME: join(root, ".rustup"),
  });
  strictEqual(nested.status, 1);
  match(nested.error, /build path/);
});
