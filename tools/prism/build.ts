// Builds the Prism speech library and keeps only the DLL and its import library.
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const repository = "https://github.com/ethindp/prism";
const output = process.env.PRISM_LIB_DIR || resolve(import.meta.dir, "..", "..", "target", "prism");

async function capture(command: string[]) {
  const child = Bun.spawn(command, { stdout: "pipe", stderr: "inherit" });
  const text = await new Response(child.stdout).text();
  const status = await child.exited;
  if (status !== 0) throw new Error(`${command[0]} failed with exit code ${status}`);
  return text;
}

async function run(command: string[], cwd: string) {
  const child = Bun.spawn(command, { cwd, stdin: "ignore", stdout: "inherit", stderr: "inherit" });
  const status = await child.exited;
  if (status !== 0) throw new Error(`${command[0]} failed with exit code ${status}`);
}

async function latestStableTag() {
  const tags = await capture([
    "git",
    "ls-remote",
    "--tags",
    "--refs",
    "--sort=-v:refname",
    repository,
  ]);
  // Release candidates such as v1.0.0-rc1 do not match.
  const tag = /refs\/tags\/(v\d+\.\d+\.\d+)$/m.exec(tags)?.[1];
  if (!tag) throw new Error(`No stable Prism release found at ${repository}.`);
  return tag;
}

// `--source` builds the newest upstream commit instead of the latest stable release.
const tag = Bun.argv.includes("--source") ? undefined : await latestStableTag();

const visualStudio = (
  await capture([
    join(
      process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)",
      "Microsoft Visual Studio",
      "Installer",
      "vswhere.exe",
    ),
    "-latest",
    "-products",
    "*",
    "-requires",
    "Microsoft.VisualStudio.Component.VC.Tools.x86.x64",
    "-property",
    "installationPath",
  ])
).trim();
if (!visualStudio) throw new Error("Building Prism requires the Visual Studio C++ build tools.");

const work = await mkdtemp(join(tmpdir(), "gf-prism-"));
try {
  await run(
    [
      "git",
      "-c",
      "advice.detachedHead=false",
      "clone",
      "--quiet",
      "--depth",
      "1",
      ...(tag ? ["--branch", tag] : []),
      repository,
      "source",
    ],
    work,
  );
  const version =
    tag ??
    (await capture(["git", "-C", join(work, "source"), "rev-parse", "--short", "HEAD"])).trim();
  console.log(`Building Prism ${version}.`);
  await writeFile(
    join(work, "build.cmd"),
    [
      "@echo off",
      `call "${join(visualStudio, "VC", "Auxiliary", "Build", "vcvars64.bat")}" >nul || exit /b 1`,
      // The Visual Studio environment script can change the current directory.
      'cd /d "%~dp0"',
      "cmake -S source -B build -G Ninja -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=ON || exit /b 1",
      "cmake --build build",
    ].join("\r\n"),
  );
  await run(["cmd.exe", "/d", "/c", "build.cmd"], work);
  await mkdir(output, { recursive: true });
  // The DLL goes last: its presence is what marks Prism as built.
  for (const name of ["prism.lib", "prism.dll"]) {
    await copyFile(join(work, "build", name), join(output, name));
  }
  console.log(`Prism ${version}: ${output}`);
} finally {
  await rm(work, { recursive: true, force: true });
}
