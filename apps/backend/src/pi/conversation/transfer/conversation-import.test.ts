import { afterEach, expect, it } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { prepareSessionImport } from "./conversation-import";
import { cleanupFixtures, fixture } from "../../test-fixture";

afterEach(cleanupFixtures);

it("copies Pi JSONL without changing its identity, source or existing files", async () => {
  const { root, cwd } = await fixture();
  const manager = SessionManager.create(cwd, join(root, "sessions"));
  const original = join(root, "history.jsonl");
  const contents = `${JSON.stringify({
    type: "session",
    version: 3,
    id: "original-id",
    timestamp: new Date().toISOString(),
    cwd,
  })}\n`;
  await writeFile(original, contents);
  await mkdir(manager.getSessionDir(), { recursive: true });
  await writeFile(join(manager.getSessionDir(), "history.jsonl"), "existing");
  const imported = prepareSessionImport(manager, original, (id) => {
    expect(id).toBe("original-id");
  });
  expect(imported).toEqual({ cwd, sessionFile: join(manager.getSessionDir(), "history-1.jsonl") });
  expect(await readFile(original, "utf8")).toBe(contents);
  expect(await readFile(imported.sessionFile, "utf8")).toBe(contents);
  expect(await readFile(join(manager.getSessionDir(), "history.jsonl"), "utf8")).toBe("existing");
  expect(SessionManager.open(imported.sessionFile).getSessionId()).toBe("original-id");
  expect(prepareSessionImport(manager, imported.sessionFile, () => {})).toEqual(imported);
});

it("leaves files unchanged when the session is retained elsewhere or the input is invalid", async () => {
  const { root, cwd } = await fixture();
  const manager = SessionManager.create(cwd, join(root, "sessions"));
  const source = join(root, "session.jsonl");
  const contents = `${JSON.stringify({
    type: "session",
    id: "retained",
    timestamp: new Date().toISOString(),
    cwd,
  })}\n`;
  await writeFile(source, contents);
  expect(() =>
    prepareSessionImport(manager, source, () => {
      throw new Error("Session ID is already retained.");
    }),
  ).toThrow("Session ID is already retained.");
  expect(await readFile(source, "utf8")).toBe(contents);
  expect(existsSync(join(manager.getSessionDir(), "session.jsonl"))).toBe(false);
  await writeFile(source, "not json");
  expect(() => prepareSessionImport(manager, source, () => {})).toThrow("Invalid session header");
  await writeFile(
    source,
    `${JSON.stringify({ type: "session", id: "missing", cwd: join(root, "missing") })}\n`,
  );
  expect(() => prepareSessionImport(manager, source, () => {})).toThrow(
    `Cannot open working directory ${join(root, "missing")}`,
  );
});

it("stores cross-project imports in the imported project's default session directory", async () => {
  const { root, cwd } = await fixture();
  const otherCwd = join(root, "other-project");
  await mkdir(otherCwd);
  const manager = SessionManager.create(cwd, join(root, "current-sessions"));
  const otherDirectory = SessionManager.create(otherCwd).getSessionDir();
  const source = join(root, "other.jsonl");
  const contents = `${JSON.stringify({
    type: "session",
    version: 3,
    id: "other-project-id",
    timestamp: new Date().toISOString(),
    cwd: otherCwd,
  })}\n`;
  await writeFile(source, contents);
  await mkdir(otherDirectory, { recursive: true });
  await writeFile(join(otherDirectory, "other.jsonl"), "existing");
  const imported = prepareSessionImport(manager, source, () => {});
  expect(imported).toEqual({ cwd: otherCwd, sessionFile: join(otherDirectory, "other-1.jsonl") });
  expect(await readFile(source, "utf8")).toBe(contents);
  expect(await readFile(join(otherDirectory, "other.jsonl"), "utf8")).toBe("existing");
  expect(await readFile(imported.sessionFile, "utf8")).toBe(contents);
  expect(existsSync(join(manager.getSessionDir(), "other.jsonl"))).toBe(false);
  expect(prepareSessionImport(manager, imported.sessionFile, () => {})).toEqual(imported);
  expect(SessionManager.continueRecent(otherCwd).getSessionId()).toBe("other-project-id");
});
