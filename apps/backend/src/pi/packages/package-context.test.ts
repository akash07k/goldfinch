import { afterEach, expect, it } from "bun:test";
import { rejects } from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ProjectTrustStore } from "@earendil-works/pi-coding-agent";
import { cleanupFixtures, fixture } from "../test-fixture";
import { createPackageContext } from "./package-context";

afterEach(cleanupFixtures);

it("lists personal and trusted project declarations without installing packages", async () => {
  const { agentDir, cwd } = await fixture(false);
  const personal = join(agentDir, "local");
  const project = join(cwd, ".pi", "local");
  await mkdir(personal);
  await mkdir(project);
  await writeFile(
    join(agentDir, "settings.json"),
    JSON.stringify({ packages: [{ source: "./local", skills: ["one"] }] }),
  );
  await writeFile(join(cwd, ".pi", "settings.json"), JSON.stringify({ packages: ["./local"] }));
  const context = await createPackageContext(agentDir, cwd, true);
  expect(context.projectTrusted).toBe(true);
  expect(context.manager.listConfiguredPackages()).toEqual([
    { source: "./local", scope: "user", filtered: true, installedPath: personal },
    { source: "./local", scope: "project", filtered: false, installedPath: project },
  ]);
});

it("does not load untrusted project declarations and observes revoked trust", async () => {
  const { agentDir, cwd } = await fixture(false);
  await writeFile(join(cwd, ".pi", "settings.json"), "{invalid project settings");
  const trust = new ProjectTrustStore(agentDir);
  trust.set(cwd, false);
  const context = await createPackageContext(agentDir, cwd, true);
  expect(context.projectTrusted).toBe(false);
  expect(context.manager.listConfiguredPackages()).toEqual([]);
  trust.set(cwd, true);
  await rejects(createPackageContext(agentDir, cwd), /Cannot load project Pi settings/);
});

it("rejects invalid personal settings instead of treating packages as empty", async () => {
  const { agentDir } = await fixture(false);
  await writeFile(join(agentDir, "settings.json"), "{invalid");
  await rejects(createPackageContext(agentDir), /Cannot load global Pi settings/);
});
