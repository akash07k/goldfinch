import { afterEach, expect, it, spyOn } from "bun:test";
import { rejects } from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { FixtureStillRunning, runFixtureProcess } from "./fixture-process";
import { cleanupFixtures, fixture, retainFixture } from "./release.fixture";

afterEach(cleanupFixtures);

async function stopLeakedGroup(pid: number) {
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error("Invalid fixture worker PID.");
  try {
    process.kill(-pid, "SIGKILL");
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) throw error;
  }
  for (let attempt = 0; attempt < 120; attempt++) {
    try {
      process.kill(-pid, 0);
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) throw error;
      return true;
    }
    await Bun.sleep(25);
  }
  return false;
}

it("stops a stalled Git descendant before removing its fixture", async () => {
  const { root, directory } = await fixture();
  await writeFile(join(root, "stall.sh"), "printf ready > ready\nsleep 30\n");
  const code = `
    const { attachFixtureProcess } = await import(${JSON.stringify(join(import.meta.dir, "fixture-process.ts"))});
    const finish = await attachFixtureProcess();
    try {
      const child = Bun.spawn(
        ["git", "-c", "alias.fixture-stall=!sh stall.sh", "fixture-stall"],
        { cwd: process.argv[1], stdout: "inherit", stderr: "inherit" },
      );
      console.error("Release fixture stage: controlled stall.");
      await child.exited;
    } finally {
      await finish();
    }
  `;
  // Bun, Git and sh must all start before this watchdog fires.
  await rejects(runFixtureProcess(["-e", code, root], process.env, 10_000), (error: unknown) => {
    if (error instanceof FixtureStillRunning) {
      retainFixture(directory);
      throw error;
    }
    expect(error).toBeInstanceOf(Error);
    if (!(error instanceof Error)) return false;
    expect(error.message).toMatch(/timed out|Release fixture process timed out/);
    expect(error.message).toContain("Release fixture stage: controlled stall.");
    return true;
  });
  expect(await readFile(join(root, "ready"), "utf8")).toBe("ready");
  await cleanupFixtures();
  expect(existsSync(directory)).toBe(false);
}, 30_000);

it.skipIf(process.platform !== "linux")(
  "stops a stalled Git descendant if the watchdog never starts",
  async () => {
    const { root, directory } = await fixture();
    await writeFile(join(root, "stall.sh"), "printf ready > ready\nsleep 30\n");
    const code = `
      await Bun.write(${JSON.stringify(join(root, "worker-pid"))}, String(process.pid));
      const child = Bun.spawn(
        ["git", "-c", "alias.fixture-stall=!sh stall.sh", "fixture-stall"],
        { cwd: process.argv[1], stdout: "inherit", stderr: "inherit" },
      );
      console.error("Release fixture stage: preparing local release.");
      await child.exited;
    `;
    let leakedGroup = false;
    try {
      await rejects(runFixtureProcess(["-e", code, root], process.env, 1_000), (error: unknown) => {
        leakedGroup = error instanceof FixtureStillRunning;
        expect(error).toBeInstanceOf(Error);
        expect(error).not.toBeInstanceOf(FixtureStillRunning);
        if (!(error instanceof Error)) return false;
        expect(error.message).toContain("timed out");
        expect(error.message).toContain("Release fixture stage: preparing local release.");
        return true;
      });
      expect(await readFile(join(root, "ready"), "utf8")).toBe("ready");
    } finally {
      if (leakedGroup) {
        retainFixture(directory);
        const pid = Number(await readFile(join(root, "worker-pid"), "utf8"));
        if (await stopLeakedGroup(pid)) await rm(directory, { recursive: true, force: true });
      }
    }
  },
  20_000,
);

it.skipIf(process.platform !== "linux")(
  "reports the last known fixture stage when shutdown cannot be confirmed",
  async () => {
    const kill = process.kill.bind(process);
    const spy = spyOn(process, "kill").mockImplementation((pid, signal) =>
      pid < 0 ? true : kill(pid, signal),
    );
    const code = `
      process.stderr.write("Release fixture stage: preparing ");
      await Bun.sleep(20);
      process.stderr.write("local release.\\nRelease fixture stage: private content.\\n");
    `;
    try {
      await rejects(runFixtureProcess(["-e", code], process.env, 1_000), (error: unknown) => {
        expect(error).toBeInstanceOf(FixtureStillRunning);
        if (!(error instanceof Error)) return false;
        expect(error.message).toContain("preparing local release");
        expect(error.message).not.toContain("private content");
        return true;
      });
    } finally {
      spy.mockRestore();
    }
  },
  15_000,
);

it.skipIf(process.platform !== "linux")(
  "stops surviving fixture processes and reports an early worker exit",
  async () => {
    const { root, directory } = await fixture();
    await writeFile(join(root, "stall.sh"), "printf ready > ready\nsleep 30\n");
    const code = `
      const { existsSync } = await import("node:fs");
      Bun.spawn(
        ["git", "-c", "alias.fixture-stall=!sh stall.sh", "fixture-stall"],
        { cwd: process.argv[1], stdout: "inherit", stderr: "inherit" },
      );
      while (!existsSync(${JSON.stringify(join(root, "ready"))})) await Bun.sleep(20);
      console.error("Release fixture stage: preparing local release.");
      process.exit(0);
    `;
    await rejects(runFixtureProcess(["-e", code, root], process.env, 10_000), (error: unknown) => {
      if (error instanceof FixtureStillRunning) retainFixture(directory);
      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(FixtureStillRunning);
      if (!(error instanceof Error)) return false;
      expect(error.message).toContain("left processes running");
      return true;
    });
  },
  20_000,
);

it("defers isolated fixture cleanup to the supervising process", async () => {
  const { directory } = await fixture();
  const code = `
    const { join } = await import("node:path");
    const { attachFixtureProcess } = await import(${JSON.stringify(join(import.meta.dir, "fixture-process.ts"))});
    const { fixture, cleanupFixtures } = await import(${JSON.stringify(join(import.meta.dir, "release.fixture.ts"))});
    const finish = await attachFixtureProcess();
    try {
      const { directory } = await fixture();
      await cleanupFixtures();
      await Bun.write(join(process.argv[1], "child-directory"), directory);
    } finally {
      await finish();
    }
  `;
  try {
    await runFixtureProcess(
      ["-e", code, directory],
      {
        ...process.env,
        GOLDFINCH_RELEASE_TEST_NAME: "cleanup probe",
        GOLDFINCH_RELEASE_TEST_ROOT: directory,
      },
      10_000,
    );
  } catch (error) {
    if (error instanceof FixtureStillRunning) retainFixture(directory);
    throw error;
  }
  const childDirectory = await readFile(join(directory, "child-directory"), "utf8");
  expect(existsSync(childDirectory)).toBe(true);
  await cleanupFixtures();
  expect(existsSync(childDirectory)).toBe(false);
}, 20_000);
