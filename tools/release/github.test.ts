import { expect, it } from "bun:test";
import { mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { removeTestDirectory, testTempRoot } from "../test-temp";
import { releaseGitEnvironment } from "./git-environment";

it("selects the branch push repository with gh and rejects multiple push destinations", async () => {
  const root = await mkdtemp(join(testTempRoot(), "goldfinch-github-test-"));
  try {
    const source = join(root, "gh.ts");
    const executable = join(root, process.platform === "win32" ? "gh.exe" : "gh");
    await writeFile(
      source,
      `if (Bun.argv.slice(2).join(" ") === "api repo") { console.log(process.env.GH_REPO); process.exit(0); }
if (Bun.argv.slice(2).join(" ") !== "repo view https://github.com/example/project.git --json nameWithOwner,url") process.exit(1);
console.log(JSON.stringify({nameWithOwner:"example/project",url:"https://github.com/example/project"}));`,
    );
    const compile = Bun.spawnSync(
      [process.execPath, "build", "--compile", source, "--outfile", executable],
      {
        cwd: root,
        stdout: "pipe",
        stderr: "pipe",
        windowsHide: true,
      },
    );
    expect(compile.exitCode).toBe(0);
    for (const args of [
      ["init"],
      ["remote", "add", "upstream", "https://example-user@github.com/example/project.git"],
    ]) {
      const result = Bun.spawnSync(["git", ...args], {
        cwd: root,
        env: releaseGitEnvironment(),
        stdout: "pipe",
        stderr: "pipe",
        windowsHide: true,
      });
      expect(result.exitCode).toBe(0);
    }
    const runner = `
import { gh, selectReleaseRepository } from ${JSON.stringify(join(import.meta.dir, "github.ts"))};
if (Bun.which("gh") !== ${JSON.stringify(executable)}) throw new Error("Fixture gh is not isolated");
console.log(await selectReleaseRepository(process.cwd(), "upstream"));
console.log((await gh("api", "repo")).trim());
`;
    const run = () =>
      Bun.spawnSync([process.execPath, "-e", runner], {
        cwd: root,
        env: releaseGitEnvironment(process.env, {
          PATH: `${root}${process.platform === "win32" ? ";" : ":"}${process.env.PATH ?? ""}`,
        }),
        stdout: "pipe",
        stderr: "pipe",
        windowsHide: true,
      });
    const selected = run();
    expect(new TextDecoder().decode(selected.stderr)).toBe("");
    expect(selected.exitCode).toBe(0);
    expect(new TextDecoder().decode(selected.stdout).trim().split(/\r?\n/)).toEqual([
      "github.com/example/project",
      "github.com/example/project",
    ]);
    const addPush = Bun.spawnSync(
      [
        "git",
        "remote",
        "set-url",
        "--add",
        "--push",
        "upstream",
        "https://github.com/other/project.git",
      ],
      {
        cwd: root,
        env: releaseGitEnvironment(),
        stdout: "pipe",
        stderr: "pipe",
        windowsHide: true,
      },
    );
    expect(addPush.exitCode).toBe(0);
    const addSecondPush = Bun.spawnSync(
      [
        "git",
        "remote",
        "set-url",
        "--add",
        "--push",
        "upstream",
        "https://github.com/third/project.git",
      ],
      {
        cwd: root,
        env: releaseGitEnvironment(),
        stdout: "pipe",
        stderr: "pipe",
        windowsHide: true,
      },
    );
    expect(addSecondPush.exitCode).toBe(0);
    const rejected = run();
    expect(rejected.exitCode).not.toBe(0);
    expect(new TextDecoder().decode(rejected.stderr)).toContain(
      "exactly one GitHub push destination",
    );
  } finally {
    await removeTestDirectory(root);
  }
}, 30_000);
