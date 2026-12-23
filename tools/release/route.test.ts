import { expect, it } from "bun:test";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { removeTestDirectory, testTempRoot } from "../test-temp";

it("routes from the immutable triggering commit, not a replacement tag annotation", async () => {
  const root = await mkdtemp(join(testTempRoot(), "goldfinch-route-test-"));
  try {
    const source = join(root, "fixture.ts");
    const git = join(root, process.platform === "win32" ? "git.exe" : "git");
    const output = join(root, "output");
    await writeFile(
      source,
      `const args = Bun.argv.slice(2);
if (args[0] === "fetch") process.exit(0);
if (args[0] === "rev-parse") console.log(process.env.TRIGGERING_COMMIT);
else if (args[0] === "show") console.log(process.env.COMMIT_SUBJECT);
else throw new Error("routing must not inspect the current tag annotation");`,
    );
    const build = Bun.spawnSync(
      [process.execPath, "build", "--compile", source, "--outfile", git],
      {
        cwd: root,
        stdout: "pipe",
        stderr: "pipe",
        windowsHide: true,
      },
    );
    expect(build.exitCode).toBe(0);
    const run = async (subject: string) => {
      await writeFile(output, "");
      const result = Bun.spawnSync(["node", join(import.meta.dir, "route.mjs")], {
        cwd: root,
        env: {
          ...process.env,
          PATH: `${root}${process.platform === "win32" ? ";" : ":"}${process.env.PATH ?? ""}`,
          GITHUB_REF: "refs/tags/v1.2.3",
          GITHUB_REF_NAME: "v1.2.3",
          GITHUB_SHA: "a".repeat(40),
          GITHUB_OUTPUT: output,
          TRIGGERING_COMMIT: "a".repeat(40),
          COMMIT_SUBJECT: subject,
        },
        stdout: "pipe",
        stderr: "pipe",
        windowsHide: true,
      });
      expect(new TextDecoder().decode(result.stderr)).toBe("");
      expect(result.exitCode).toBe(0);
      return readFile(output, "utf8");
    };
    expect(await run("chore(release): v1.2.3 [local]")).toBe("hosted=false\n");
    expect(await run("chore(release): v1.2.3")).toBe("hosted=true\n");
  } finally {
    await removeTestDirectory(root);
  }
}, 30_000);
