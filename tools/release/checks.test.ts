import { expect, it } from "bun:test";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { removeTestDirectory, testTempRoot } from "../test-temp";

it("waits for the dispatched CI run and rejects failures or mismatched commits", async () => {
  const root = await mkdtemp(join(testTempRoot(), "goldfinch-hosted-checks-"));
  try {
    const source = join(root, "fixture.ts");
    const executable = join(root, process.platform === "win32" ? "gh.exe" : "gh");
    const state = join(root, "run.json");
    await writeFile(
      source,
      `import { readFile, writeFile } from "node:fs/promises";
const args = Bun.argv.slice(2);
if (args[1]?.endsWith("/dispatches")) {
  if (!args.includes("ref=refs/tags/v1.2.3") || !args.includes("return_run_details=true")) {
    throw new Error("incorrect workflow dispatch");
  }
  console.log(JSON.stringify({workflow_run_id: 11}));
} else if (args[1]?.endsWith("/actions/runs/11")) {
  const run = await readFile(process.env.FIXTURE_RUN, "utf8");
  if (JSON.parse(run).status !== "completed") await writeFile(process.env.FIXTURE_PENDING, "seen");
  console.log(run);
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
import { existsSync } from "node:fs";
const release = {tag:"v1.2.3",commit:"a".repeat(40),branch:"main",remote:"origin",target:"refs/heads/main"};
const run = {id:11,head_branch:release.tag,head_sha:release.commit,event:"workflow_dispatch",status:"completed",conclusion:"failure"};
for (const conclusion of ["failure", "cancelled", "skipped", null]) {
  run.conclusion = conclusion;
  await writeFile(process.env.FIXTURE_RUN, JSON.stringify(run));
  try {
    await waitForHostedChecks(release);
    throw new Error("accepted unsuccessful checks");
  } catch (error) {
    if (!String(error).includes("did not pass")) throw error;
  }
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
run.status = "in_progress";
run.conclusion = null;
await writeFile(process.env.FIXTURE_RUN, JSON.stringify(run));
let settled = false;
const waiting = waitForHostedChecks(release, 50).then(() => { settled = true; });
const deadline = Date.now() + 10_000;
while (!existsSync(process.env.FIXTURE_PENDING) && Date.now() < deadline) await Bun.sleep(20);
if (!existsSync(process.env.FIXTURE_PENDING) || settled) throw new Error("did not wait for incomplete checks");
run.status = "completed";
run.conclusion = "success";
await writeFile(process.env.FIXTURE_RUN, JSON.stringify(run));
await waiting;
`;
    const result = Bun.spawnSync([process.execPath, "-e", runner], {
      cwd: root,
      env: {
        ...process.env,
        PATH: `${root}${process.platform === "win32" ? ";" : ":"}${process.env.PATH ?? ""}`,
        FIXTURE_RUN: state,
        FIXTURE_PENDING: join(root, "pending"),
      },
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

it("keeps every CI group in a failure-sensitive platform gate", async () => {
  const workflow = Bun.YAML.parse(
    await readFile(join(import.meta.dir, "..", "..", ".github", "workflows", "ci.yml"), "utf8"),
  ) as {
    jobs: Record<
      string,
      {
        "runs-on": string;
        if?: string;
        needs?: string[];
        steps: {
          if?: string;
          uses?: string;
          run?: string;
          env?: Record<string, string>;
          with?: Record<string, string | number>;
          "working-directory"?: string;
        }[];
      }
    >;
  };
  const setup = Bun.YAML.parse(
    await readFile(
      join(import.meta.dir, "..", "..", ".github", "actions", "setup-ci", "action.yml"),
      "utf8",
    ),
  ) as { runs: { using: string; steps: { if: string; shell: string; run: string }[] } };
  expect(setup.runs.using).toBe("composite");
  for (const [platform, shell] of [
    ["Windows", "pwsh"],
    ["Linux", "bash"],
  ] as const) {
    const steps = setup.runs.steps.filter((step) => step.if === `runner.os == '${platform}'`);
    expect(steps).toHaveLength(2);
    expect(steps.every((step) => step.shell === shell)).toBe(true);
    expect(steps[0]?.run).toContain("npm install --global bun@1.5.0");
    expect(steps[1]?.run).toContain("bun install --frozen-lockfile");
    expect(steps[1]?.run).toContain("bun x --no-install vp run --no-cache contracts#build");
  }
  const platforms = {
    windows: [
      "windows-project",
      "windows-web",
      "windows-backend",
      "windows-tools",
      "windows-android",
      "windows-native",
    ],
    linux: ["linux-backend", "linux-standalone"],
  };
  const commands: Record<string, string[]> = {
    "windows-project": [
      "bun x --no-install vp run --no-cache check",
      "cargo fmt --all --check",
      "cargo test -p goldfinch-line-limit",
    ],
    "windows-web": ["bun x --no-install vp test run"],
    "windows-backend": ["bun run --filter backend test"],
    "windows-android": [
      '& "$env:ANDROID_HOME\\cmdline-tools\\latest\\bin\\sdkmanager.bat" "platforms;android-37.0"',
      ".\\gradlew.bat --no-daemon testDebugUnitTest assembleDebug lintDebug",
    ],
    "windows-tools": [
      "bun x --no-install vp run --no-cache test:tools",
      "bun --no-install test tools\\portable\\feed.integration.test.ts",
    ],
    "windows-native": [
      "cargo clippy --workspace --all-targets --all-features -- -D warnings",
      "cargo test -p goldfinch --lib",
      "cargo test -p goldfinch",
      "bun x --no-install vp run --no-cache web#build",
      "bun --no-install tools\\embedded-test.ts",
    ],
    "linux-backend": ["bun run --filter backend test"],
    "linux-standalone": [
      "bun --no-install test --timeout=30000 stage.test.ts",
      "bun --no-install test --timeout=30000 compile.test.ts",
      "bun --no-install test --timeout=30000 tools/release/fixture-process.test.ts tools/release/local-linux.test.ts",
    ],
  };
  expect(Object.keys(workflow.jobs).toSorted()).toEqual(
    [...Object.keys(platforms), ...Object.values(platforms).flat()].toSorted(),
  );
  for (const [platform, groups] of Object.entries(platforms)) {
    const gate = workflow.jobs[platform];
    if (!gate) throw new Error(`Missing ${platform} CI gate.`);
    expect(gate.needs).toEqual(groups);
    expect(gate.if).toBe("${{ always() }}");
    const step = gate.steps[0]!;
    expect(step.env?.JOBS).toBe("${{ toJSON(needs) }}");
    const script = /^node -e '(.+)'$/.exec(step.run?.trim() ?? "")?.[1];
    expect(script).toBeDefined();
    if (!script) throw new Error("Missing CI gate script.");
    for (const group of groups) {
      const job = workflow.jobs[group];
      if (!job) throw new Error(`Missing ${group} CI job.`);
      expect(job["runs-on"]).toBe(platform === "windows" ? "windows-latest" : "ubuntu-latest");
      expect(job.needs).toBeUndefined();
      expect(job.if).toBeUndefined();
      expect(job.steps[0]?.uses).toBe("actions/checkout@v7");
      expect(job.steps.map((item) => item.uses)).toContain("./.github/actions/setup-ci");
      for (const command of commands[group]!) {
        expect(job.steps.map((item) => item.run)).toContain(command);
      }
    }
    for (const group of groups) {
      for (const result of ["success", "failure", "cancelled", "skipped", "unknown"]) {
        const jobs = Object.fromEntries(groups.map((name) => [name, { result: "success" }]));
        jobs[group] = { result };
        const check = Bun.spawnSync(["node", "-e", script], {
          env: { ...process.env, JOBS: JSON.stringify(jobs) },
          stdout: "pipe",
          stderr: "pipe",
          windowsHide: true,
        });
        expect(check.exitCode).toBe(result === "success" ? 0 : 1);
      }
    }
  }
  const android = workflow.jobs["windows-android"]!;
  expect(android.steps.find((step) => step.uses === "actions/setup-java@v5")?.with).toEqual({
    distribution: "temurin",
    "java-version": 25,
  });
  expect(android.steps.find((step) => step.run === commands["windows-android"]![1])).toHaveProperty(
    "working-directory",
    "apps/android",
  );
  const condition = (job: string, run: string) =>
    workflow.jobs[job]!.steps.find((step) => step.run?.trim() === run)?.if;
  const full =
    "${{ inputs.full_native || github.event_name == 'schedule' || github.event_name == 'workflow_dispatch' }}";
  expect(condition("windows-native", "cargo test -p goldfinch --lib")).toBe(
    "${{ !inputs.full_native && github.event_name != 'schedule' && github.event_name != 'workflow_dispatch' }}",
  );
  for (const run of commands["windows-native"]!.slice(3)) {
    expect(condition("windows-native", run)).toBe(full);
  }
  expect(condition("windows-tools", commands["windows-tools"]![1]!)).toBe(full);
  const release = Bun.YAML.parse(
    await readFile(
      join(import.meta.dir, "..", "..", ".github", "workflows", "release.yml"),
      "utf8",
    ),
  ) as { jobs: { checks: { if?: string; with?: { full_native?: boolean } } } };
  expect(release.jobs.checks.with?.full_native).toBe(true);
  expect(release.jobs.checks.if).toBe("needs.route.outputs.hosted == 'true'");
});
