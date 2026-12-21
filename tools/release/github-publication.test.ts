import { expect, it } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { testTempRoot } from "../test-temp";

it("publishes through the GitHub CLI adapter using an isolated CLI fixture", async () => {
  const root = await mkdtemp(join(testTempRoot(), "goldfinch-gh-publish-test-"));
  try {
    const source = join(root, "gh.ts");
    const executable = join(root, process.platform === "win32" ? "gh.exe" : "gh");
    const state = join(root, "state.json");
    await writeFile(state, JSON.stringify({ draft: false, assets: [] }));
    await writeFile(
      source,
      `
import { readFile, writeFile, copyFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { createHash } from "node:crypto";
const args = Bun.argv.slice(2);
const path = process.env.FIXTURE_STATE;
const state = JSON.parse(await readFile(path, "utf8"));
const draft = { id: 1, tag_name: "v1.2.3", draft: true, prerelease: false, body: "Curated notes", assets: state.assets };
if (args[0] === "api" && args[1].includes("/releases?")) {
  console.log(JSON.stringify([state.draft ? [draft] : []]));
} else if (args[0] === "api" && args[1].includes("/git/ref/tags/")) {
  console.log("{}");
} else if (args[0] === "api" && args[1].endsWith("/releases/assets/123") && args.includes("DELETE")) {
  state.deletedAsset = 123;
} else if (args[0] === "api" && args.includes("POST")) {
  state.draft = true;
  console.log(JSON.stringify(draft));
} else if (args[0] === "api" && args[1].endsWith("/releases/1")) {
  console.log(JSON.stringify(draft));
} else if (args[0] === "release" && args[1] === "upload") {
  if (args.includes("--clobber")) throw new Error("must not overwrite draft assets");
  const file = args[3], bytes = await readFile(file), name = basename(file);
  await copyFile(file, join(process.env.FIXTURE_DIRECTORY, name));
  state.assets.push({id:state.assets.length + 1, name, size:bytes.length, state:"uploaded", digest:"sha256:" + createHash("sha256").update(bytes).digest("hex")});
} else if (args[0] === "release" && args[1] === "download") {
  const name = args[args.indexOf("--pattern") + 1], directory = args[args.indexOf("--dir") + 1];
  await copyFile(join(process.env.FIXTURE_DIRECTORY, name), join(directory, name));
} else if (args[0] === "release" && args[1] === "edit" && args.includes("--verify-tag")) {
  state.published = true;
} else {
  throw new Error("Unexpected fixture gh command: " + args.join(" "));
}
await writeFile(path, JSON.stringify(state));
`,
    );
    const compiled = Bun.spawnSync(
      [process.execPath, "build", "--compile", source, "--outfile", executable],
      { cwd: root, stdout: "pipe", stderr: "pipe", windowsHide: true },
    );
    expect(compiled.exitCode).toBe(0);
    const first = join(root, "windows.zip");
    const second = join(root, "linux.tar.gz");
    await writeFile(first, "windows fixture");
    await writeFile(second, "linux fixture");
    const stored = join(root, "stored");
    await mkdir(stored);
    const runner = `
import { githubReleaseHost } from ${JSON.stringify(join(import.meta.dir, "github.ts"))};
import { publishRelease } from ${JSON.stringify(join(import.meta.dir, "publish.ts"))};
if (Bun.which("gh") !== ${JSON.stringify(executable)}) throw new Error("Fixture gh is not isolated");
await githubReleaseHost.deleteAsset(123);
await publishRelease(githubReleaseHost, {tag:"v1.2.3", prerelease:false, notes:"Curated notes"}, ${JSON.stringify([first, second])});
`;
    const result = Bun.spawnSync([process.execPath, "-e", runner], {
      cwd: root,
      env: {
        ...process.env,
        TMPDIR: root,
        TEMP: root,
        TMP: root,
        PATH: `${root}${process.platform === "win32" ? ";" : ":"}${process.env.PATH ?? ""}`,
        FIXTURE_STATE: state,
        FIXTURE_DIRECTORY: stored,
      },
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    });
    expect(new TextDecoder().decode(result.stderr)).toBe("");
    expect(result.exitCode).toBe(0);
    expect(await Bun.file(state).json()).toMatchObject({
      published: true,
      deletedAsset: 123,
      assets: [{ name: "windows.zip" }, { name: "linux.tar.gz" }],
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);
