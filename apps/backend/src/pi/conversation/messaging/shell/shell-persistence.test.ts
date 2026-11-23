import { afterEach, expect, it } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { hasConversationMessages } from "../../../sessions/manager";
import { persistShellHistory } from "./shell-persistence";
import { cleanupFixtures, fixture } from "../../../test-fixture";

afterEach(cleanupFixtures);

it("persists Pi's shell-only history and lets subsequent Pi messages append", async () => {
  const { root, cwd } = await fixture();
  const manager = SessionManager.create(cwd, join(root, "sessions"));
  const file = manager.getSessionFile()!;
  manager.appendMessage({
    role: "bashExecution",
    command: "echo hello",
    output: "hello",
    exitCode: 0,
    cancelled: false,
    truncated: false,
    timestamp: Date.now(),
  });
  expect(hasConversationMessages(manager)).toBe(true);
  expect(existsSync(dirname(file))).toBe(false);
  persistShellHistory(manager, false);
  const reopened = SessionManager.open(file, undefined, cwd);
  expect(reopened.getEntries()).toEqual(manager.getEntries());
  manager.appendMessage({ role: "user", content: "Next", timestamp: Date.now() });
  expect(SessionManager.open(file, undefined, cwd).getEntries()).toEqual(manager.getEntries());
  persistShellHistory(manager, false);
  await unlink(file);
  expect(() => persistShellHistory(manager, false)).toThrow(/unavailable or changed/);
});

it("does not overwrite a conflicting session file or invent a missing restored file", async () => {
  const { root, cwd } = await fixture();
  const manager = SessionManager.create(cwd, join(root, "sessions"));
  const file = manager.getSessionFile()!;
  manager.appendMessage({
    role: "bashExecution",
    command: "echo hello",
    output: "hello",
    exitCode: 0,
    cancelled: false,
    truncated: false,
    timestamp: Date.now(),
  });
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, "other contents");
  expect(() => persistShellHistory(manager, false)).toThrow(/unexpected session file/i);
  expect(await readFile(file, "utf8")).toBe("other contents");
  await unlink(file);
  expect(() => persistShellHistory(manager, true)).toThrow(/unavailable or changed/);
});
