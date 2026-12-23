import { expect, it } from "bun:test";
import { copyFile, mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { removeTestDirectory, testTempRoot } from "../test-temp";

it("confirms duplicate deletion and reports changed, active, or partial state", async () => {
  const root = await mkdtemp(join(testTempRoot(), "goldfinch-duplicate-test-"));
  try {
    const source = join(root, "fixture.ts");
    const executable = join(root, process.platform === "win32" ? "gh.exe" : "gh");
    const git = join(root, process.platform === "win32" ? "git.exe" : "git");
    const state = join(root, "state.json");
    await writeFile(
      source,
      `import { basename } from "node:path";
import { readFile, writeFile } from "node:fs/promises";
const args = Bun.argv.slice(2);
const state = JSON.parse(await readFile(process.env.FIXTURE_STATE, "utf8"));
const save = async () => writeFile(process.env.FIXTURE_STATE, JSON.stringify(state));
if (basename(process.execPath).toLowerCase().startsWith("git")) {
  if (args[0] === "remote") console.log("https://github.com/example/project.git");
  else if (args[0] === "rev-parse") {
    if (!state.localTag) process.exit(1);
    console.log(state.localTag);
  } else if (args[0] === "tag" && args[1] === "--delete") {
    state.localTag = null; await save();
  } else throw new Error("unexpected git " + args.join(" "));
} else if (args[0] === "repo") {
  console.log(JSON.stringify({nameWithOwner:"example/project",url:"https://github.com/example/project"}));
} else if (args[1]?.includes("matching-refs")) {
  console.log(JSON.stringify(state.remoteTag ? [{ref:"refs/tags/v1.2.3",object:{sha:state.remoteTag}}] : []));
} else if (args[1]?.includes("/releases?")) {
  console.log(JSON.stringify([state.release ? [state.release] : []]));
} else if (args[1]?.includes("/actions/runs?")) {
  if (args[1].includes("branch=") || !args.includes("--paginate")) throw Error("workflow query must include all pages without a branch filter");
  const isCI = typeof state.active === "string" && state.active.startsWith("ci");
  const workflow = isCI ? ".github/workflows/ci.yml" : ".github/workflows/release.yml";
  const event = isCI ? "workflow_dispatch" : "push";
  const other = {head_branch:null,status:"completed",path:".github/workflows/release.yml",event:"push"};
  const active = {head_branch:state.active === "ci-unknown" ? null : "v1.2.3",status:"in_progress",path:workflow,event};
  console.log(JSON.stringify([{workflow_runs:[other]}, {workflow_runs:state.active ? [active] : []}]));
} else if (args.includes("DELETE") && args[1]?.includes("/releases/")) {
  state.release = null; await save();
} else if (args.includes("DELETE") && args[1]?.includes("/git/refs/tags/")) {
  if (state.failRemote) process.exit(1);
  state.remoteTag = null; await save();
} else throw new Error("unexpected gh " + args.join(" "));
`,
    );
    const build = Bun.spawnSync(
      [process.execPath, "build", "--compile", source, "--outfile", executable],
      { cwd: root, stdout: "pipe", stderr: "pipe", windowsHide: true },
    );
    expect(build.exitCode).toBe(0);
    await copyFile(executable, git);
    await writeFile(
      state,
      JSON.stringify({
        localTag: "a".repeat(40),
        remoteTag: "b".repeat(40),
        release: {
          id: 1,
          tag_name: "v1.2.3",
          draft: false,
          name: "v1.2.3",
          body: "Release notes",
          prerelease: false,
          target_commitish: "main",
          updated_at: "2026-01-01T00:00:00Z",
          assets: [
            {
              id: 2,
              name: "asset.zip",
              size: 12,
              digest: "sha256:example",
              updated_at: "2026-01-01T00:00:00Z",
            },
          ],
        },
        active: false,
      }),
    );
    const environment = {
      ...process.env,
      PATH: `${root}${process.platform === "win32" ? ";" : ":"}${process.env.PATH ?? ""}`,
      FIXTURE_STATE: state,
      FIXTURE_GH: executable,
      FIXTURE_GIT: git,
    };
    for (const name of ["GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GH_HOST", "GH_REPO"])
      delete environment[name as keyof typeof environment];
    const runner = `
import { inspectDuplicate, removeDuplicate } from ${JSON.stringify(join(import.meta.dir, "duplicates.ts"))};
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
if (!Bun.which("gh") || resolve(Bun.which("gh")) !== resolve(process.env.FIXTURE_GH)) throw Error("fixture gh was not selected");
if (!Bun.which("git") || resolve(Bun.which("git")) !== resolve(process.env.FIXTURE_GIT)) throw Error("fixture git was not selected");
const read = async () => JSON.parse(await readFile(process.env.FIXTURE_STATE, "utf8"));
const write = async (value) => writeFile(process.env.FIXTURE_STATE, JSON.stringify(value));
const inspect = () => inspectDuplicate(process.cwd(), "origin", "v1.2.3");
const confirm = () => Promise.resolve("DELETE v1.2.3");
const report = () => {};
const verify = async () => {};
let before = await inspect();
if (await removeDuplicate(process.cwd(),"origin",before,async () => "no",report,verify)) throw Error("decline deleted");
if (JSON.stringify(await inspect()) !== JSON.stringify(before)) throw Error("decline changed state");
try {
  await removeDuplicate(process.cwd(),"origin",before,async () => {
    const s = await read(); s.remoteTag = "c".repeat(40); await write(s); return "DELETE v1.2.3";
  },report,verify);
  throw Error("changed state accepted");
} catch (error) {
  if (!String(error).includes("changed while awaiting confirmation")) throw error;
}
let s = await read(); s.remoteTag = "b".repeat(40); await write(s);
for (const active of ["release", "ci"]) {
  s = await read(); s.active = active; await write(s);
  before = await inspect();
  try {
    await removeDuplicate(process.cwd(),"origin",before,confirm,report,verify);
    throw Error("active workflow accepted");
  } catch (error) {
    if (!String(error).includes("still active")) throw error;
  }
}
s = await read(); s.active = "ci-unknown"; await write(s);
before = await inspect();
try {
  await removeDuplicate(process.cwd(),"origin",before,confirm,report,verify);
  throw Error("unidentified active workflow accepted");
} catch (error) {
  if (!String(error).includes("Cannot identify the ref")) throw error;
}
s = await read(); s.active = false; await write(s);
for (const mutate of [
  (s) => { s.release.body = "Changed"; },
  (s) => { s.release.assets[0].id = 3; },
]) {
  before = await inspect();
  const original = await read();
  try {
    await removeDuplicate(process.cwd(),"origin",before,async () => {
      const current = await read(); mutate(current); await write(current); return "DELETE v1.2.3";
    },report,verify);
    throw Error("changed release accepted");
  } catch (error) {
    if (!String(error).includes("changed while awaiting confirmation")) throw error;
  }
  await write(original);
}
s = await read(); s.failRemote = true; await write(s);
before = await inspect();
try {
  await removeDuplicate(process.cwd(),"origin",before,confirm,report,verify);
  throw Error("partial failure accepted");
} catch (error) {
  if (!String(error).includes("Deletion was incomplete")) throw error;
}
s = await read();
if (s.release !== null || !s.remoteTag || !s.localTag) throw Error("partial failure state incorrect");
s.failRemote = false; await write(s);
before = await inspect();
if (!await removeDuplicate(process.cwd(),"origin",before,confirm,report,verify)) throw Error("deletion declined");
s = await read();
if (s.release !== null || s.remoteTag !== null || s.localTag !== null) throw Error("deletion incomplete");
`;
    const result = Bun.spawnSync([process.execPath, "-e", runner], {
      cwd: root,
      env: environment,
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    });
    expect(new TextDecoder().decode(result.stderr)).toBe("");
    expect(result.exitCode).toBe(0);
  } finally {
    await removeTestDirectory(root);
  }
}, 30_000);
