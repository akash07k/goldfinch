import { afterEach, describe, expect, it } from "bun:test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as sdk from "@earendil-works/pi-coding-agent";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { createSessionManager } from "../manager";
import { activatePiProfile } from "../pi-profile";
import { discoverSessions } from "./discovery";
import { cleanupFixtures, fixture } from "../../test-fixture";

afterEach(cleanupFixtures);

describe("session discovery", () => {
  it("finds old-profile sessions only when their root is explicitly included after a switch", async () => {
    const { root, cwd, agentDir } = await fixture(false);
    delete process.env.PI_CODING_AGENT_DIR;
    const previous = await activatePiProfile(root, { kind: "directory", path: agentDir });
    const session = SessionManager.create(
      cwd,
      join(previous.activeDirectory, "sessions", "project"),
    );
    session.appendMessage({ role: "user", content: "previous profile", timestamp: Date.now() });
    const path = session.getSessionFile()!;
    previous.release();
    const current = await activatePiProfile(root, { kind: "managed" });
    try {
      const options = {
        defaultRoot: join(sdk.getAgentDir(), "sessions"),
        customRoots: [] as string[],
        now: new Date(),
      };
      expect((await discoverSessions(options)).directories).toEqual([]);
      const withPreviousRoot = await discoverSessions({
        ...options,
        customRoots: [join(previous.activeDirectory, "sessions")],
      });
      expect(
        withPreviousRoot.directories.flatMap((group) => group.sessions.map((s) => s.path)),
      ).toContain(path);
      expect(await readFile(path, "utf8")).toContain("previous profile");
    } finally {
      current.release();
    }
  });

  it("finds sessions in default and custom stores and groups by local message day", async () => {
    const { root, cwd, agentDir } = await fixture(false);
    const custom = join(root, "custom-sessions");
    const defaultSession = SessionManager.create(cwd);
    const customSession = SessionManager.create(cwd, custom);
    const now = new Date(2026, 3, 5, 12);
    const message = (daysAgo: number) => ({
      role: "user" as const,
      content: `message ${daysAgo}`,
      timestamp: new Date(2026, 3, 5 - daysAgo, 23).getTime(),
    });
    defaultSession.appendMessage(message(0));
    customSession.appendMessage(message(6));

    const result = await discoverSessions({
      defaultRoot: join(agentDir, "sessions"),
      customRoots: [custom, custom],
      now,
    });
    expect(result.errors).toEqual([]);
    expect(result.directories).toHaveLength(1);
    const group = result.directories[0]!;
    expect(group.cwd).toBe(cwd);
    expect(group.sessions.map((session) => session.path)).toEqual([
      defaultSession.getSessionFile()!,
      customSession.getSessionFile()!,
    ]);
    expect(group.today.map((session) => session.path)).toEqual([defaultSession.getSessionFile()!]);
    expect(group.last7Days.map((session) => session.path)).toEqual([
      customSession.getSessionFile()!,
    ]);
    expect(group.yesterday).toEqual([]);
  });

  it("scans children of a custom root already visited as a default-root child", async () => {
    const { cwd, agentDir } = await fixture(false);
    const defaultRoot = join(agentDir, "sessions");
    const customRoot = join(defaultRoot, "shared");
    const direct = SessionManager.create(cwd, customRoot);
    const nested = SessionManager.create(cwd, join(customRoot, "nested"));
    direct.appendMessage({ role: "user", content: "direct", timestamp: Date.now() });
    nested.appendMessage({ role: "user", content: "nested", timestamp: Date.now() });
    const result = await discoverSessions({
      defaultRoot,
      customRoots: [customRoot, customRoot],
      now: new Date(),
    });
    expect(result.errors).toEqual([]);
    expect(result.directories[0]?.sessions.map((session) => session.path).sort()).toEqual(
      [direct.getSessionFile()!, nested.getSessionFile()!].sort(),
    );
  });

  it("uses nonoverlapping calendar cutoffs and refreshes changed sessions", async () => {
    const { root, cwd, agentDir } = await fixture(false);
    const custom = join(root, "sessions");
    const now = new Date(2026, 10, 4, 12);
    const ages = [1, 2, 6, 7, 14, 15, 29, 30];
    const sessions: SessionManager[] = [];
    for (const age of ages) {
      const session = SessionManager.create(cwd, custom);
      sessions.push(session);
      session.appendMessage({
        role: "user",
        content: `day ${age}`,
        timestamp: new Date(2026, 10, 4 - age, 23).getTime(),
      });
    }
    const options = { defaultRoot: join(agentDir, "sessions"), customRoots: [custom], now };
    const first = await discoverSessions(options);
    const directory = first.directories[0]!;
    expect(directory.sessions).toHaveLength(8);
    expect(directory.yesterday).toHaveLength(1);
    expect(directory.last7Days).toHaveLength(2);
    expect(directory.last15Days).toHaveLength(2);
    expect(directory.last30Days).toHaveLength(2);

    const latest = SessionManager.create(cwd, custom);
    latest.appendMessage({ role: "user", content: "new", timestamp: now.getTime() });
    sessions[0]!.appendMessage({ role: "user", content: "edited", timestamp: now.getTime() });
    const refreshed = await discoverSessions(options);
    expect(refreshed.directories[0]!.sessions).toHaveLength(9);
    expect(refreshed.directories[0]!.today.map((session) => session.path)).toEqual(
      expect.arrayContaining([latest.getSessionFile()!, sessions[0]!.getSessionFile()!]),
    );
  });

  it("reports missing roots, invalid files and missing working directories without modifying them", async () => {
    const { root, cwd, agentDir } = await fixture(false);
    const custom = join(root, "sessions");
    await mkdir(custom);
    const invalid = join(custom, "invalid.jsonl");
    const content = '{"type":"session","id":"session","cwd":"private"}\n{broken}\n';
    await writeFile(invalid, content);
    const missingCwd = join(root, "missing-project");
    const missingSession = SessionManager.create(cwd, custom);
    missingSession.appendMessage({ role: "user", content: "saved", timestamp: Date.now() });
    const path = missingSession.getSessionFile()!;
    const persisted = await readFile(path, "utf8");
    await writeFile(path, persisted.replace(JSON.stringify(cwd), JSON.stringify(missingCwd)));
    const result = await discoverSessions({
      defaultRoot: join(agentDir, "sessions"),
      customRoots: [custom, join(root, "missing-store")],
      now: new Date(),
    });
    expect(result.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: invalid, kind: "invalid-session" }),
        expect.objectContaining({ path: missingCwd, kind: "working-directory" }),
        expect.objectContaining({ path: join(root, "missing-store"), kind: "storage-root" }),
      ]),
    );
    expect(await readFile(invalid, "utf8")).toBe(content);
    expect(await readFile(path, "utf8")).toBe(
      persisted.replace(JSON.stringify(cwd), JSON.stringify(missingCwd)),
    );
  });

  it("finds environment, global and known-project configured session directories", async () => {
    const { root, cwd, agentDir } = await fixture(false);
    const globalRoot = join(root, "global-sessions");
    const envRoot = join(root, "environment-sessions");
    const projectRoot = join(root, "project-sessions");
    await writeFile(join(agentDir, "settings.json"), JSON.stringify({ sessionDir: globalRoot }));
    await writeFile(
      join(cwd, ".pi", "settings.json"),
      JSON.stringify({ sessionDir: join("..", "project-sessions") }),
    );
    for (const dir of [globalRoot, envRoot, projectRoot]) {
      const session = SessionManager.create(cwd, dir);
      session.appendMessage({ role: "user", content: "configured", timestamp: Date.now() });
    }

    const result = await discoverSessions({
      defaultRoot: join(agentDir, "sessions"),
      customRoots: [],
      agentDir,
      knownCwds: [cwd],
      environmentSessionDir: envRoot,
      now: new Date(),
    });
    expect(result.errors).toEqual([]);
    expect(result.directories).toHaveLength(1);
    expect(result.directories[0]!.sessions).toHaveLength(3);
  });

  it("reports invalid Pi configuration without exposing or changing its contents", async () => {
    const { cwd, agentDir } = await fixture(false);
    const path = join(agentDir, "settings.json");
    const content = '{"secret":"private-content",';
    await writeFile(path, content);
    const result = await discoverSessions({
      defaultRoot: join(agentDir, "sessions"),
      customRoots: [],
      agentDir,
      knownCwds: [cwd],
      now: new Date(),
    });
    expect(result.errors).toEqual([
      { path, kind: "storage-root", message: "Cannot read Pi settings." },
    ]);
    expect(JSON.stringify(result.errors)).not.toContain("private-content");
    expect(await readFile(path, "utf8")).toBe(content);
  });

  it("lists and opens a session with a malformed line, as Pi does", async () => {
    const { root, cwd, agentDir } = await fixture(false);
    const custom = join(root, "sessions");
    const session = SessionManager.create(cwd, custom);
    session.appendMessage({ role: "user", content: "saved", timestamp: Date.now() });
    const path = session.getSessionFile()!;
    const content = `${await readFile(path, "utf8")}{"type":"message","id":"torn`;
    await writeFile(path, content);
    const result = await discoverSessions({
      defaultRoot: join(agentDir, "sessions"),
      customRoots: [custom],
      now: new Date(),
    });
    expect(result.errors).toEqual([]);
    expect(result.directories[0]!.sessions.map((entry) => entry.path)).toEqual([path]);
    expect(createSessionManager(sdk, cwd, path, custom).getEntries()).toEqual(session.getEntries());
  });

  it("reports an invalid parent path without hiding the session", async () => {
    const { root, cwd, agentDir } = await fixture(false);
    const custom = join(root, "sessions");
    const session = SessionManager.create(cwd, custom);
    session.appendMessage({ role: "user", content: "saved", timestamp: Date.now() });
    const path = session.getSessionFile()!;
    const content = await readFile(path, "utf8");
    const [header, ...entries] = content.split("\n");
    const invalid = [
      JSON.stringify({ ...JSON.parse(header!), parentSession: 42 }),
      ...entries,
    ].join("\n");
    await writeFile(path, invalid);
    const result = await discoverSessions({
      defaultRoot: join(agentDir, "sessions"),
      customRoots: [custom],
      now: new Date(),
    });
    expect(result.errors).toContainEqual({
      path,
      kind: "invalid-session",
      message: "Invalid parent session path.",
    });
    expect(result.directories[0]?.sessions[0]).toMatchObject({
      path,
      parentSessionPath: undefined,
    });
    expect(await readFile(path, "utf8")).toBe(invalid);
  });

  it("reports relative manually configured roots instead of resolving against the backend directory", async () => {
    const { agentDir } = await fixture(false);
    const result = await discoverSessions({
      defaultRoot: join(agentDir, "sessions"),
      customRoots: ["relative"],
      now: new Date(),
    });
    expect(result.errors).toEqual([
      {
        path: "relative",
        kind: "storage-root",
        message: "Session storage roots must be absolute.",
      },
    ]);
  });
});
