import { copyFile, mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { archiveTar } from "../archive-tar";
import { inspectReleaseFeed } from "../portable/feed";
import { inspectArchive } from "./archive";
import { releaseAssetPaths } from "./assets";
import { gh } from "./github";
import { inspectArtifact, inspectionBuildPaths } from "./inspect";
import { releaseMetadata } from "./metadata";
import { parseVersion } from "./notes";
import { selectPredecessor } from "./predecessor";
import type { PreparedRelease } from "./release";

async function run(command: string, args: string[], cwd: string) {
  const child = Bun.spawn([command, ...args], {
    cwd,
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
  });
  const status = await child.exited;
  if (status !== 0) throw new Error(`${command} failed with exit code ${status}.`);
}

async function linux(script: string, args: string[], cwd: string) {
  const contents = await readFile(script);
  const child = Bun.spawn(["wsl", "--exec", "bash", "-s", "--", ...args], {
    cwd,
    stdin: "pipe",
    stdout: "inherit",
    stderr: "inherit",
  });
  await child.stdin.write(contents);
  await child.stdin.end();
  const status = await child.exited;
  if (status !== 0) throw new Error(`The WSL release step failed with exit code ${status}.`);
}

async function gitArchiveTools(root: string) {
  const child = Bun.spawn(["git", "--exec-path"], {
    cwd: root,
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const [output, error, status] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (status !== 0) throw new Error(`Cannot locate Git's archive tools: ${error.trim()}`);
  const bin = resolve(output.trim(), "..", "..", "..", "usr", "bin");
  const tar = join(bin, "tar.exe");
  const gzip = join(bin, "gzip.exe");
  if (!(await Bun.file(tar).exists()) || !(await Bun.file(gzip).exists())) {
    throw new Error("Local releases require Git for Windows with GNU tar and gzip.");
  }
  return { tar, gzip };
}

export async function archiveLinux(root: string, directory: string, archive: string) {
  const { tar, gzip } = await gitArchiveTools(root);
  const uncompressed = archive.slice(0, -3);
  if (!archive.endsWith(".tar.gz")) throw new Error("Expected a .tar.gz Linux archive.");
  await run(
    tar,
    [
      "--force-local",
      "--owner=0",
      "--group=0",
      "--numeric-owner",
      "--mode=u+rw,go+r,a+X,go-w",
      "--exclude=./goldfinch-backend",
      "-cf",
      uncompressed,
      ".",
    ],
    directory,
  );
  await run(
    tar,
    [
      "--force-local",
      "--owner=0",
      "--group=0",
      "--numeric-owner",
      "--mode=u+rwx,go+rx,go-w",
      "-rf",
      uncompressed,
      "goldfinch-backend",
    ],
    directory,
  );
  await run(gzip, ["-n", uncompressed], root);
}

export async function checkLocalReleaseTools(root: string, options: { wslChecks: boolean }) {
  if (process.platform !== "win32" || process.arch !== "x64" || Bun.version !== "1.5.0") {
    throw new Error("Local releases require Windows x64 and Bun 1.5.0.");
  }
  for (const command of ["git", "gh", "cargo", "vpk", ...(options.wslChecks ? ["wsl"] : [])]) {
    if (!Bun.which(command)) throw new Error(`Local releases require ${command} on PATH.`);
  }
  const tar = archiveTar();
  if (!Bun.which(tar)) throw new Error(`Local releases require Windows tar at ${tar}.`);
  await gitArchiveTools(root);
  const vpk = Bun.spawn(["vpk", "--skip-updates", "--help"], {
    cwd: root,
    stdout: "pipe",
    stderr: "inherit",
    windowsHide: true,
  });
  const help = await new Response(vpk.stdout).text();
  if ((await vpk.exited) !== 0 || !help.includes("Velopack CLI 1.2.161,")) {
    throw new Error("Local releases require Velopack CLI 1.2.161.");
  }
  await run("gh", ["auth", "status"], root);
  if (options.wslChecks) {
    await linux(join(root, "tools", "release", "local-linux.sh"), ["--check"], root);
  }
}

export async function withLocalAssets<T>(
  root: string,
  release: PreparedRelease,
  consume: (assets: {
    metadata: Awaited<ReturnType<typeof releaseMetadata>>;
    paths: string[];
  }) => Promise<T>,
  options: { wslChecks: boolean },
): Promise<T> {
  const temporary = await mkdtemp(join(tmpdir(), "gf-"));
  const checkout = join(temporary, "s");
  const linuxOutput = join(temporary, "linux");
  try {
    await mkdir(linuxOutput);
    await run("git", ["clone", "--no-hardlinks", "--no-checkout", "--", root, checkout], root);
    await run("git", ["checkout", "--detach", release.commit], checkout);
    const metadata = await releaseMetadata(checkout, release.tag);
    const channel = parseVersion(metadata.version).prerelease ? "prerelease" : "stable";
    const windows = join(checkout, "dist", "velopack", channel);
    await run("bun", ["install", "--frozen-lockfile"], checkout);
    await run("bun", ["x", "--no-install", "vp", "run", "--no-cache", "contracts#build"], checkout);
    await run("cargo", ["fetch", "--locked"], checkout);
    await run("bun", ["x", "--no-install", "vp", "run", "--no-cache", "check"], checkout);
    await run("cargo", ["fmt", "--all", "--check"], checkout);
    await run("cargo", ["check", "-p", "goldfinch"], checkout);
    await run(
      "cargo",
      ["clippy", "--workspace", "--all-targets", "--all-features", "--", "-D", "warnings"],
      checkout,
    );
    await run("bun", ["x", "--no-install", "vp", "run", "--no-cache", "test"], checkout);
    await run("bun", ["--no-install", "tools\\native-test.ts"], checkout);
    await run("cargo", ["test", "-p", "goldfinch-line-limit"], checkout);
    await run(
      "bun",
      ["--no-install", "test", "tools\\portable\\feed.integration.test.ts"],
      checkout,
    );

    const releases: unknown = JSON.parse(
      await gh("api", "repos/{owner}/{repo}/releases?per_page=100", "--paginate", "--slurp"),
    );
    const previous = selectPredecessor(releases, metadata.version);
    if (previous) {
      await mkdir(windows, { recursive: true });
      await gh(
        "release",
        "download",
        previous.tag,
        "--dir",
        windows,
        "--pattern",
        previous.package,
        "--pattern",
        "releases.win.json",
      );
    }
    if ((await inspectReleaseFeed(windows, metadata.version, "before")) !== previous?.version) {
      throw new Error("The downloaded predecessor does not match the selected release.");
    }
    await run("bun", ["x", "--no-install", "vp", "run", "--no-cache", "build:velopack"], checkout);
    await run(
      "bun",
      ["x", "--no-install", "vp", "run", "--no-cache", "build:standalone"],
      checkout,
    );
    const standalone = join(windows, "Goldfinch-backend-windows-x64.zip");
    // Explorer shows a ZIP as empty when its entry names start with "./".
    await run(
      archiveTar(),
      [
        "--format=zip",
        "-cf",
        standalone,
        "-C",
        "dist\\standalone",
        ...(await readdir(join(checkout, "dist", "standalone"))),
      ],
      checkout,
    );
    const linuxStandalone = join(temporary, "linux-standalone");
    const linuxArchive = join(linuxOutput, "Goldfinch-backend-linux-x64.tar.gz");
    await run(
      "bun",
      [
        "--no-install",
        "tools\\standalone\\build.ts",
        "--target",
        "linux-x64",
        "--output",
        linuxStandalone,
      ],
      checkout,
    );
    await archiveLinux(checkout, linuxStandalone, linuxArchive);
    if (!options.wslChecks) {
      console.log(
        "Linux package execution was not checked locally; hosted Linux source checks do not execute this package.",
      );
    }
    await inspectReleaseFeed(windows, metadata.version, "after", previous?.version);
    const paths = releaseAssetPaths(windows, linuxOutput, metadata.version, previous?.version);
    const inspectionPaths = [
      ...inspectionBuildPaths(),
      temporary,
      checkout,
      ...(process.env.CARGO_TARGET_DIR ? [resolve(checkout, process.env.CARGO_TARGET_DIR)] : []),
    ];
    const full = join(windows, `Goldfinch-${metadata.version.split("+")[0]}-full.nupkg`);
    const old = previous && join(windows, previous.package);
    const delta =
      previous && join(windows, `Goldfinch-${metadata.version.split("+")[0]}-delta.nupkg`);
    if (old) await inspectArchive(old, inspectionPaths);
    for (const path of paths.slice(1)) {
      await inspectArchive(
        path,
        inspectionPaths,
        path === delta && old ? { base: old, full } : undefined,
      );
    }
    const feed = join(temporary, "feed");
    await mkdir(feed);
    await copyFile(join(windows, "releases.win.json"), join(feed, "releases.win.json"));
    await inspectArtifact(feed, inspectionPaths);
    if (options.wslChecks) {
      await linux(
        join(checkout, "tools", "release", "local-linux.sh"),
        [checkout, release.commit, linuxArchive],
        checkout,
      );
    }
    return await consume({ metadata, paths });
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}
