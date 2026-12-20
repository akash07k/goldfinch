import { expect, it } from "bun:test";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { archiveTar } from "../archive-tar";
import { testTempRoot } from "../test-temp";
import { archiveLinux } from "./local-build";

const windowsTest = process.platform === "win32" ? it : it.skip;
windowsTest(
  "archives the Linux backend with executable permissions",
  async () => {
    const root = await mkdtemp(join(testTempRoot(), "goldfinch-linux-archive-test-"));
    try {
      const source = join(root, "package");
      const archive = join(root, "backend.tar.gz");
      await mkdir(join(source, "web"), { recursive: true });
      await writeFile(join(source, "goldfinch-backend"), "backend");
      await writeFile(join(source, "web", "index.html"), "frontend");
      await archiveLinux(resolve(import.meta.dir, "..", ".."), source, archive);
      const listing = Bun.spawnSync([archiveTar(), "-tvzf", archive], {
        stdout: "pipe",
        stderr: "pipe",
        windowsHide: true,
      });
      expect(listing.exitCode).toBe(0);
      const lines = new TextDecoder().decode(listing.stdout).split(/\r?\n/);
      const backend = lines.filter((line) => /(?:\s|\/)goldfinch-backend$/.test(line));
      expect(backend).toHaveLength(1);
      expect(backend[0]?.slice(0, 10)).toMatch(/^-..x..x..x$/);
      expect(backend[0]).toMatch(/^\S+\s+\d+\s+0\s+0\s/);
      expect(lines.some((line) => line.endsWith("web/index.html"))).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
  30_000,
);

windowsTest(
  "does not invoke WSL by default and fails when requested WSL is unavailable",
  async () => {
    const root = await mkdtemp(join(testTempRoot(), "goldfinch-local-tools-test-"));
    try {
      const source = join(root, "tool.ts");
      const executable = join(root, "tool.exe");
      const marker = join(root, "wsl-called");
      await writeFile(
        source,
        `import { basename } from "node:path";
import { writeFileSync } from "node:fs";
const name = basename(process.execPath).toLowerCase();
if (name === "vpk.exe") console.log("Velopack CLI 1.2.161,");
if (name === "wsl.exe") { writeFileSync(process.env.WSL_MARKER, "called"); process.exit(1); }`,
      );
      const build = Bun.spawnSync(
        [process.execPath, "build", "--compile", source, "--outfile", executable],
        { cwd: root, windowsHide: true },
      );
      expect(build.exitCode).toBe(0);
      for (const name of ["gh.exe", "vpk.exe", "cargo.exe", "wsl.exe"]) {
        await copyFile(executable, join(root, name));
      }
      const project = resolve(import.meta.dir, "..", "..");
      const git = Bun.which("git");
      if (!git) throw new Error("Git is required for the release fixture.");
      const runner = `
import { checkLocalReleaseTools } from ${JSON.stringify(join(import.meta.dir, "local-build.ts"))};
await checkLocalReleaseTools(process.argv[1], { wslChecks: process.argv[2] === "true" });
`;
      const run = (requested: boolean) =>
        Bun.spawnSync([process.execPath, "-e", runner, project, String(requested)], {
          cwd: project,
          env: {
            ...process.env,
            WSL_MARKER: marker,
            PATH: `${root};${resolve(git, "..")};${process.env.SystemRoot}\\System32`,
          },
          stdout: "pipe",
          stderr: "pipe",
          windowsHide: true,
        });
      expect(run(false).exitCode).toBe(0);
      expect(await Bun.file(marker).exists()).toBe(false);
      expect(run(true).exitCode).not.toBe(0);
      expect(await Bun.file(marker).text()).toBe("called");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
  30_000,
);
