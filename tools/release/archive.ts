import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { archiveTar } from "../archive-tar";
import { inspectArtifact } from "./inspect";

async function run(command: string, args: string[], allowDifference = false) {
  const child = Bun.spawn([command === "tar" ? archiveTar() : command, ...args], {
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const [output, error, status] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (status !== 0 && !(allowDifference && status === 1)) {
    throw new Error(`${command} failed (${status}): ${error.trim()}`);
  }
  return { output, status };
}

async function unpack(archive: string, directory: string) {
  const names = (await run("tar", ["-tf", archive])).output.trim().split(/\r?\n/);
  const details = (await run("tar", ["-tvf", archive])).output.trim().split(/\r?\n/);
  if (
    !names[0] ||
    names.length !== details.length ||
    names.some(
      (name) =>
        name.startsWith("/") ||
        /^[a-z]:/i.test(name) ||
        name.includes("\\") ||
        name.split("/").includes(".."),
    ) ||
    details.some((line) => !line.startsWith("-") && !line.startsWith("d"))
  ) {
    throw new Error("The release archive has unsupported or unsafe entries.");
  }
  await mkdir(directory);
  await run("tar", ["-xf", archive, "-C", directory]);
}

export async function inspectArchive(
  archive: string,
  paths: string[],
  delta?: { base: string; full: string },
) {
  const temporary = await mkdtemp(join(tmpdir(), "goldfinch-inspection-"));
  try {
    const content = join(temporary, "content");
    await unpack(archive, content);
    await inspectArtifact(content, paths, delta ? "delta" : "content");
    if (delta) {
      const reconstructed = join(temporary, "reconstructed.nupkg");
      await run("vpk", [
        "--skip-updates",
        "delta",
        "patch",
        "--base",
        delta.base,
        "--patch",
        archive,
        "--output",
        reconstructed,
      ]);
      const patched = join(temporary, "patched");
      const full = join(temporary, "full");
      await unpack(reconstructed, patched);
      await unpack(delta.full, full);
      await inspectArtifact(patched, paths);
      await inspectArtifact(full, paths);
      const comparison = await run(
        "git",
        ["diff", "--no-index", "--quiet", "--no-ext-diff", "--no-textconv", full, patched],
        true,
      );
      if (comparison.status !== 0) {
        throw new Error("The reconstructed delta does not match the full package.");
      }
    }
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}
