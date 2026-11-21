import { afterEach, expect, it } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import * as Pi from "@earendil-works/pi-coding-agent";
import { branchSession } from "../conversation/branch/branch-session";
import { configuredSessionDirectory, createSessionManager, resolveSwitch } from "./manager";
import { cleanupFixtures, fixture } from "../test-fixture";

afterEach(cleanupFixtures);

it("uses the environment, project, global, and default session directories in order", async () => {
  const { root, cwd, agentDir } = await fixture(false);
  const global = join(root, "global-sessions");
  const project = join(root, "project-sessions");
  const environment = join(root, "environment-sessions");
  await writeFile(join(agentDir, "settings.json"), JSON.stringify({ sessionDir: global }));
  await writeFile(
    join(cwd, ".pi", "settings.json"),
    JSON.stringify({ sessionDir: join("..", "project-sessions") }),
  );
  expect(
    createSessionManager(Pi, cwd, undefined, configuredSessionDirectory(cwd)).getSessionDir(),
  ).toBe(project);

  process.env.PI_CODING_AGENT_SESSION_DIR = join("..", "environment-sessions");
  expect(
    createSessionManager(Pi, cwd, undefined, configuredSessionDirectory(cwd)).getSessionDir(),
  ).toBe(environment);

  process.env.PI_CODING_AGENT_SESSION_DIR = join("~", "pi-sessions");
  expect(configuredSessionDirectory(cwd)).toBe(join(homedir(), "pi-sessions"));

  delete process.env.PI_CODING_AGENT_SESSION_DIR;
  await writeFile(join(cwd, ".pi", "settings.json"), "{}");
  expect(
    createSessionManager(Pi, cwd, undefined, configuredSessionDirectory(cwd)).getSessionDir(),
  ).toBe(global);

  await writeFile(join(agentDir, "settings.json"), "{}");
  expect(
    createSessionManager(Pi, cwd, undefined, configuredSessionDirectory(cwd)).getSessionDir(),
  ).toBe(Pi.SessionManager.create(cwd).getSessionDir());
});

it("keeps an existing session in place while new branches use its configured directory", async () => {
  const { root, cwd } = await fixture(false);
  const original = Pi.SessionManager.create(cwd, join(root, "old-sessions"));
  const first = original.appendMessage({ role: "user", content: "First", timestamp: 1 });
  const last = original.appendMessage({ role: "user", content: "Second", timestamp: 2 });
  const source = original.getSessionFile()!;
  const before = await readFile(source, "utf8");
  const configured = join(root, "new-sessions");
  await writeFile(join(cwd, ".pi", "settings.json"), JSON.stringify({ sessionDir: configured }));

  const opened = createSessionManager(Pi, cwd, source, configuredSessionDirectory(cwd));
  expect(opened.getSessionFile()).toBe(source);
  expect(opened.getSessionDir()).toBe(configured);
  expect(opened.getCustomSessionDir()).toBe(configured);
  for (const [id, position] of [
    [first, "before"],
    [last, "at"],
  ] as const) {
    const branch = branchSession(opened, id, position).manager;
    expect(dirname(branch.getSessionFile()!)).toBe(configured);
    expect(branch.getCustomSessionDir()).toBe(configured);
  }
  expect(await readFile(source, "utf8")).toBe(before);
});

it("uses the configured directory when recovering a remembered unsent draft", async () => {
  const { root, cwd } = await fixture(false);
  const configured = join(root, "new-sessions");
  const missing = join(root, "missing.jsonl");
  await writeFile(join(cwd, ".pi", "settings.json"), JSON.stringify({ sessionDir: configured }));
  const result = await resolveSwitch(Pi, { cwd, sessionFile: missing }, undefined, async () => ({
    cwd,
    sessionFile: missing,
    draft: "Keep this draft",
  }));
  expect(result.draftSource?.draft).toBe("Keep this draft");
  expect(dirname(result.manager.getSessionFile()!)).toBe(configured);
});

it("reports unreadable settings rather than silently selecting a different directory", async () => {
  const { cwd } = await fixture(false);
  const settings = join(cwd, ".pi", "settings.json");
  await writeFile(settings, "{invalid");
  expect(() => configuredSessionDirectory(cwd)).toThrow(/settings/i);
  expect(await readFile(settings, "utf8")).toBe("{invalid");
});
