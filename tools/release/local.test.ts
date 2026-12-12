import { expect, it } from "bun:test";
import { rejects } from "node:assert/strict";
import { localReleaseArguments, publishLocalRelease } from "./local";
import type { PreparedRelease } from "./release";

const release: PreparedRelease = {
  tag: "v1.2.3",
  commit: "a".repeat(40),
  branch: "main",
  remote: "origin",
  target: "refs/heads/main",
};

it("accepts resume and optional WSL checks and rejects incomplete or extra arguments", () => {
  expect(localReleaseArguments([])).toEqual({ tag: undefined, wslChecks: false });
  expect(localReleaseArguments(["--", "--resume", "v1.2.3", "--wsl-checks"])).toEqual({
    tag: "v1.2.3",
    wslChecks: true,
  });
  expect(() => localReleaseArguments(["--", "--resume"])).toThrow();
  expect(() => localReleaseArguments(["--resume", "v1.2.3", "extra"])).toThrow();
});

function fixture(failure?: "repository" | "build" | "push" | "publish") {
  const events: string[] = [];
  const reports: string[] = [];
  const checks: boolean[] = [];
  const actions = {
    async repository() {
      events.push("repository");
      if (failure === "repository") throw new Error("repository unavailable");
      return "github.com/example/project";
    },
    async build(
      _root: string,
      _release: PreparedRelease,
      consume: (assets: {
        metadata: { version: string; prerelease: boolean; notes: string };
        paths: string[];
      }) => Promise<void>,
      options: { wslChecks: boolean },
    ) {
      events.push("build");
      checks.push(options.wslChecks);
      if (failure === "build") throw new Error("platform check failed");
      await consume({
        metadata: { version: "1.2.3", prerelease: false, notes: "Curated notes" },
        paths: ["windows.zip", "linux.tar.gz"],
      });
    },
    async push() {
      events.push("push");
      if (failure === "push") throw new Error("push failed");
    },
    async publish(
      _host: unknown,
      metadata: { tag: string; prerelease: boolean; notes: string },
      paths: string[],
    ) {
      events.push("publish");
      expect(metadata).toEqual({ tag: "v1.2.3", prerelease: false, notes: "Curated notes" });
      expect(paths).toEqual(["windows.zip", "linux.tar.gz"]);
      if (failure === "publish") throw new Error("upload failed");
    },
  };
  const run = (answer: string, wslChecks = false) =>
    publishLocalRelease(
      "fixture",
      release,
      async (prompt) => {
        events.push("confirm");
        expect(prompt).toContain("github.com/example/project");
        return answer;
      },
      (message) => reports.push(message),
      { wslChecks },
      actions,
    );
  return { events, reports, checks, run };
}

it("publishes both platform assets only after confirmation and push", async () => {
  const data = fixture();
  await data.run("yes");
  expect(data.events).toEqual(["repository", "build", "confirm", "repository", "push", "publish"]);
  expect(data.reports.join("\n")).toContain("Published v1.2.3");
});

it("does not push or publish when confirmation is declined", async () => {
  const data = fixture();
  await data.run("n");
  expect(data.events).toEqual(["repository", "build", "confirm"]);
  expect(data.reports.join("\n")).toContain("--resume v1.2.3");
});

it("preserves explicitly requested WSL checks in the build and recovery command", async () => {
  const data = fixture("build");
  await rejects(data.run("yes", true), /--resume v1\.2\.3 --wsl-checks/);
  expect(data.checks).toEqual([true]);
  expect(data.events).toEqual(["repository", "build"]);
});

it.each([
  { failure: "repository", expected: ["repository"] },
  { failure: "build", expected: ["repository", "build"] },
  { failure: "push", expected: ["repository", "build", "confirm", "repository", "push"] },
  {
    failure: "publish",
    expected: ["repository", "build", "confirm", "repository", "push", "publish"],
  },
] as const)("stops and reports recovery when $failure fails", async ({ failure, expected }) => {
  const data = fixture(failure);
  await rejects(data.run("yes"), /--resume v1\.2\.3/);
  expect(data.events).toEqual([...expected]);
});
