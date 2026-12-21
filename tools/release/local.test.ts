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

function fixture(
  failure?:
    | "repository"
    | "build"
    | "push"
    | "checks"
    | "verifyTag"
    | "verifyAfterChecks"
    | "verifyAfterConfirmation"
    | "verifyBeforePublication"
    | "publish",
  replacementAnswer?: string,
) {
  const events: string[] = [];
  const reports: string[] = [];
  const checks: boolean[] = [];
  let verifications = 0;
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
    async checks(checkedRelease: PreparedRelease) {
      events.push("checks");
      expect(checkedRelease).toEqual(release);
      if (failure === "checks") throw new Error("hosted checks failed");
    },
    async verifyTag() {
      events.push("verifyTag");
      verifications++;
      if (
        failure === "verifyTag" ||
        (failure === "verifyAfterChecks" && verifications === 2) ||
        (failure === "verifyAfterConfirmation" && verifications === 3) ||
        (failure === "verifyBeforePublication" && verifications === 4)
      ) {
        throw new Error("tag changed");
      }
    },
    async publish(
      _host: unknown,
      metadata: { tag: string; prerelease: boolean; notes: string },
      paths: string[],
      confirmReplacement?: (assets: string[]) => Promise<boolean>,
      verifyRelease?: () => Promise<void>,
    ) {
      events.push("publish");
      expect(metadata).toEqual({ tag: "v1.2.3", prerelease: false, notes: "Curated notes" });
      expect(paths).toEqual(["windows.zip", "linux.tar.gz"]);
      if (failure === "publish") throw new Error("upload failed");
      if (replacementAnswer !== undefined) {
        if (!confirmReplacement || !(await confirmReplacement(["windows.zip"]))) {
          throw new Error("replacement declined");
        }
        await verifyRelease?.();
      }
      await verifyRelease?.();
    },
  };
  const run = (answer: string, wslChecks = false) =>
    publishLocalRelease(
      "fixture",
      release,
      async (prompt) => {
        if (prompt.startsWith("Replace these existing draft assets")) {
          events.push("confirmReplacement");
          expect(prompt).toContain("windows.zip");
          return replacementAnswer ?? "";
        }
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

it("publishes both platform assets only after confirmation, push, and hosted checks", async () => {
  const data = fixture();
  await data.run("yes");
  expect(data.events).toEqual([
    "repository",
    "build",
    "confirm",
    "repository",
    "push",
    "verifyTag",
    "checks",
    "repository",
    "verifyTag",
    "publish",
    "repository",
    "verifyTag",
  ]);
  expect(data.reports.join("\n")).toContain("Published v1.2.3");
});

it.each([
  { answer: "REPLACE v1.2.3", accepted: true },
  { answer: "yes", accepted: false },
])("requires the exact replacement confirmation", async ({ answer, accepted }) => {
  const data = fixture(undefined, answer);
  if (accepted) {
    await data.run("yes");
    expect(data.reports.join("\n")).toContain("Published v1.2.3");
  } else {
    await rejects(data.run("yes"), /Local release failed/);
    expect(data.reports.join("\n")).not.toContain("Published v1.2.3");
  }
  expect(data.events).toContain("confirmReplacement");
});

it.each(["verifyAfterConfirmation", "verifyBeforePublication"] as const)(
  "stops if release verification fails at %s",
  async (failure) => {
    const data = fixture(failure, "REPLACE v1.2.3");
    await rejects(data.run("yes"), /Local release failed/);
    expect(data.reports.join("\n")).not.toContain("Published v1.2.3");
    expect(data.events).toContain("confirmReplacement");
  },
);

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
    failure: "checks",
    expected: ["repository", "build", "confirm", "repository", "push", "verifyTag", "checks"],
  },
  {
    failure: "verifyTag",
    expected: ["repository", "build", "confirm", "repository", "push", "verifyTag"],
  },
  {
    failure: "verifyAfterChecks",
    expected: [
      "repository",
      "build",
      "confirm",
      "repository",
      "push",
      "verifyTag",
      "checks",
      "repository",
      "verifyTag",
    ],
  },
  {
    failure: "publish",
    expected: [
      "repository",
      "build",
      "confirm",
      "repository",
      "push",
      "verifyTag",
      "checks",
      "repository",
      "verifyTag",
      "publish",
    ],
  },
] as const)("stops and reports recovery when $failure fails", async ({ failure, expected }) => {
  const data = fixture(failure);
  await rejects(data.run("yes"), /--resume v1\.2\.3/);
  expect(data.events).toEqual([...expected]);
});
