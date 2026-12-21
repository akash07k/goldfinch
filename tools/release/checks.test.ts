import { expect, it } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { testTempRoot } from "../test-temp";

it("waits for the dispatched CI run and rejects failures or mismatched commits", async () => {
  const root = await mkdtemp(join(testTempRoot(), "goldfinch-hosted-checks-"));
  try {
    const source = join(root, "fixture.ts");
    const executable = join(root, process.platform === "win32" ? "gh.exe" : "gh");
    const state = join(root, "run.json");
    await writeFile(
      source,
      `import { readFile } from "node:fs/promises";
const args = Bun.argv.slice(2);
if (args[1]?.endsWith("/dispatches")) {
  if (!args.includes("ref=refs/tags/v1.2.3") || !args.includes("return_run_details=true")) {
    throw new Error("incorrect workflow dispatch");
  }
  console.log(JSON.stringify({workflow_run_id: 11}));
} else if (args[1]?.endsWith("/actions/runs/11")) {
  console.log(await readFile(process.env.FIXTURE_RUN, "utf8"));
} else {
  throw new Error("unexpected gh arguments " + args.join(" "));
}`,
    );
    const build = Bun.spawnSync(
      [process.execPath, "build", "--compile", source, "--outfile", executable],
      { cwd: root, stdout: "pipe", stderr: "pipe", windowsHide: true },
    );
    expect(build.exitCode).toBe(0);
    const runner = `
import { waitForHostedChecks } from ${JSON.stringify(join(import.meta.dir, "checks.ts"))};
import { writeFile } from "node:fs/promises";
const release = {tag:"v1.2.3",commit:"a".repeat(40),branch:"main",remote:"origin",target:"refs/heads/main"};
const run = {id:11,head_branch:release.tag,head_sha:release.commit,event:"workflow_dispatch",status:"completed",conclusion:"failure"};
await writeFile(process.env.FIXTURE_RUN, JSON.stringify(run));
try {
  await waitForHostedChecks(release);
  throw new Error("accepted failed checks");
} catch (error) {
  if (!String(error).includes("did not pass")) throw error;
}
run.conclusion = "success";
run.head_sha = "b".repeat(40);
await writeFile(process.env.FIXTURE_RUN, JSON.stringify(run));
try {
  await waitForHostedChecks(release);
  throw new Error("accepted another commit");
} catch (error) {
  if (!String(error).includes("does not match")) throw error;
}
run.head_sha = release.commit;
run.event = "push";
await writeFile(process.env.FIXTURE_RUN, JSON.stringify(run));
try {
  await waitForHostedChecks(release);
  throw new Error("accepted a different event");
} catch (error) {
  if (!String(error).includes("does not match")) throw error;
}
run.event = "workflow_dispatch";
run.id = 12;
await writeFile(process.env.FIXTURE_RUN, JSON.stringify(run));
try {
  await waitForHostedChecks(release);
  throw new Error("accepted a different run");
} catch (error) {
  if (!String(error).includes("does not match")) throw error;
}
run.id = 11;
await writeFile(process.env.FIXTURE_RUN, JSON.stringify(run));
await waitForHostedChecks(release);
`;
    const result = Bun.spawnSync([process.execPath, "-e", runner], {
      cwd: root,
      env: {
        ...process.env,
        PATH: `${root}${process.platform === "win32" ? ";" : ":"}${process.env.PATH ?? ""}`,
        FIXTURE_RUN: state,
      },
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    });
    expect(new TextDecoder().decode(result.stderr)).toBe("");
    expect(result.exitCode).toBe(0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);
