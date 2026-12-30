import { afterEach, expect, it, spyOn } from "bun:test";
import { rejects } from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  parseSessionEntries,
  ProjectTrustStore,
  SessionManager,
} from "@earendil-works/pi-coding-agent";
import { createConversation } from "../conversation/conversation";
import { cleanupFixtures, fixture } from "../test-fixture";
import { assertFinishedSession } from "./manager";
import { persistSessionHistory } from "./session-persistence";
import { usageBreakdown } from "./session-statistics";

afterEach(cleanupFixtures);

const usage = {
  input: 42,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 42,
  cost: { input: 1, output: 0, cacheRead: 0, cacheWrite: 0, total: 1 },
};

it("preserves startup and shutdown extension usage in selected and retained sessions", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  await writeFile(
    join(cwd, ".pi", "extensions", "usage.js"),
    `export default (pi) => {
      for (const event of ["session_start", "session_shutdown"]) {
        pi.on(event, () => pi.appendUsage({
          kind: event, provider: "fixture", model: "worker", usage: ${JSON.stringify(usage)}
        }));
      }
    };`,
  );
  const first = SessionManager.create(cwd, join(root, "sessions"));
  const second = SessionManager.create(cwd, join(root, "sessions"));
  const conversation = createConversation(
    () => {},
    () => {},
  );
  try {
    expect(await conversation.open(first)).toBe(true);
    expect(await conversation.open(second)).toBe(true);
  } finally {
    await conversation.close();
  }
  for (const manager of [first, second]) {
    const file = manager.getSessionFile()!;
    expect(existsSync(file)).toBe(true);
    const reopened = SessionManager.open(file, undefined, cwd);
    expect(reopened.getEntries().filter((entry) => entry.type === "usage")).toHaveLength(2);
    expect(usageBreakdown(reopened.getEntries())).toContainEqual(
      expect.objectContaining({ key: "fixture/worker", tokens: 84 }),
    );
    reopened.appendMessage({ role: "user", content: "Later message", timestamp: Date.now() });
    reopened.appendUsage("later", "fixture", "worker", usage);
    const afterAppend = SessionManager.open(file, undefined, cwd);
    expect(afterAppend.getEntries()).toEqual(reopened.getEntries());
    expect(usageBreakdown(afterAppend.getEntries())).toContainEqual(
      expect.objectContaining({ key: "fixture/worker", tokens: 126 }),
    );
  }
});

it("keeps Pi's in-memory and setup-only sessions unpersisted", async () => {
  const { root, cwd } = await fixture();
  const memory = SessionManager.inMemory(cwd);
  memory.appendUsage("fixture", "fixture", "worker", usage);
  persistSessionHistory(memory, false, "usage");
  expect(memory.getSessionFile()).toBeUndefined();

  const empty = SessionManager.create(cwd, join(root, "sessions"));
  empty.appendModelChange("fixture", "worker");
  persistSessionHistory(empty, false, "usage");
  expect(existsSync(empty.getSessionFile()!)).toBe(false);
});

it("writes usage history once and allows the same Pi manager to append", async () => {
  const { root, cwd } = await fixture();
  const manager = SessionManager.create(cwd, join(root, "sessions"));
  const file = manager.getSessionFile()!;
  manager.appendUsage("first", "fixture", "worker", usage);
  persistSessionHistory(manager, false, "usage");
  persistSessionHistory(manager, false, "usage");
  manager.appendUsage("second", "fixture", "worker", usage);
  manager.appendMessage({ role: "user", content: "Later message", timestamp: Date.now() });
  const reopened = SessionManager.open(file, undefined, cwd);
  expect(reopened.getEntries()).toEqual(manager.getEntries());
  expect(reopened.getEntries().filter((entry) => entry.type === "usage")).toHaveLength(2);
});

it("reports a removed persisted usage-only file during session finalization", async () => {
  const { root, cwd } = await fixture();
  const manager = SessionManager.create(cwd, join(root, "sessions"));
  manager.appendUsage("first", "fixture", "worker", usage);
  persistSessionHistory(manager, false, "usage");
  await unlink(manager.getSessionFile()!);
  expect(() => persistSessionHistory(manager, false, "usage")).toThrow(/unavailable or changed/);
  await rejects(
    assertFinishedSession({ parseSessionEntries }, manager, false),
    /history may have been lost/,
  );
});

it("reports collisions and write failures without overwriting existing files", async () => {
  const { root, cwd } = await fixture();
  const manager = SessionManager.create(cwd, join(root, "sessions"));
  manager.appendUsage("first", "fixture", "worker", usage);
  const file = manager.getSessionFile()!;
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, "unrelated history");
  expect(() => persistSessionHistory(manager, false, "usage")).toThrow(/unexpected session file/);
  expect(await readFile(file, "utf8")).toBe("unrelated history");

  const blocked = join(root, "blocked");
  const other = SessionManager.create(cwd, join(blocked, "sessions"));
  other.appendUsage("first", "fixture", "worker", usage);
  await writeFile(blocked, "not a directory");
  expect(() => persistSessionHistory(other, false, "usage")).toThrow(/Cannot save usage history/);
  expect(await readFile(blocked, "utf8")).toBe("not a directory");
});

it("refuses to write when Pi's persistence state is incompatible", async () => {
  const { root, cwd } = await fixture();
  const manager = SessionManager.create(cwd, join(root, "sessions"));
  manager.appendUsage("first", "fixture", "worker", usage);
  const file = manager.getSessionFile()!;
  Object.defineProperty(manager, "flushed", { value: false, writable: false });
  expect(() => persistSessionHistory(manager, false, "usage")).toThrow(
    "Pi session persistence is unavailable or changed",
  );
  expect(existsSync(file)).toBe(false);
});

it("reports a usage persistence failure during conversation release", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const manager = SessionManager.create(cwd, join(root, "sessions"));
  const conversation = createConversation(
    () => {},
    () => {},
  );
  expect(await conversation.open(manager)).toBe(true);
  manager.appendUsage("first", "fixture", "worker", usage);
  const file = manager.getSessionFile()!;
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, "unrelated history");
  await rejects(conversation.close(), /unexpected session file/);
  expect(await readFile(file, "utf8")).toBe("unrelated history");
});

it("reports missing history when a background session is released", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const first = SessionManager.create(cwd, join(root, "sessions"));
  first.appendMessage({ role: "user", content: "History", timestamp: 1 });
  const second = SessionManager.create(cwd, join(root, "sessions"));
  const conversation = createConversation(
    () => {},
    () => {},
  );
  expect(await conversation.open(first)).toBe(true);
  expect(await conversation.open(second)).toBe(true);
  await unlink(first.getSessionFile()!);
  await rejects(conversation.close(), /history may have been lost/);
});

it("reports a changed session path on release", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const manager = SessionManager.create(cwd, join(root, "sessions"));
  const conversation = createConversation(
    () => {},
    () => {},
  );
  expect(await conversation.open(manager)).toBe(true);
  const getSessionFile = spyOn(manager, "getSessionFile").mockReturnValue(
    join(root, "other.jsonl"),
  );
  try {
    await rejects(conversation.close(), /session changed while it was open/);
  } finally {
    getSessionFile.mockRestore();
  }
});
