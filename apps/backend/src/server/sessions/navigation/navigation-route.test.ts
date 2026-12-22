import { afterEach, expect, it } from "bun:test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { loadSettings } from "../../../settings/settings";
import { cleanupFixtures, fixture } from "../../../pi/test-fixture";
import { eventReader } from "../../../test-support/streams";
import { createFoundationHandler } from "../../foundation";
import { navigationRoute } from "./navigation-route";

afterEach(cleanupFixtures);

it("persists pins and order, rejects unsaved sessions, and preserves other preferences", async () => {
  const { root, cwd } = await fixture(false);
  const store = await loadSettings(root);
  await store.save({ ...store.settings, composer: { sendKey: "ctrl-enter" } });
  const first = SessionManager.create(cwd, join(root, "first"));
  const second = SessionManager.create(cwd, join(root, "second"));
  const empty = SessionManager.create(cwd, join(root, "empty"));
  first.appendMessage({ role: "user", content: "first", timestamp: Date.now() });
  second.appendMessage({ role: "user", content: "second", timestamp: Date.now() });
  const firstFile = first.getSessionFile()!;
  const secondFile = second.getSessionFile()!;
  await mkdir(empty.getSessionDir(), { recursive: true });
  await writeFile(empty.getSessionFile()!, `${JSON.stringify(empty.getHeader())}\n`);
  let published = 0;
  const errors: Error[] = [];
  const app = navigationRoute(
    () => store.settings,
    (navigation) => store.save({ ...store.settings, navigation }),
    () => published++,
    (error) => errors.push(error),
  );
  const post = (body: unknown) =>
    app.request("http://localhost/navigation", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  expect((await post({ kind: "directory", cwd, pinned: true })).status).toBe(200);
  expect(
    (await post({ kind: "session", cwd, sessionFile: empty.getSessionFile(), pinned: true }))
      .status,
  ).toBe(422);
  empty.appendMessage({
    role: "toolResult",
    toolCallId: "call",
    toolName: "tool",
    content: [{ type: "text", text: "result" }],
    isError: false,
    timestamp: Date.now(),
  });
  await writeFile(
    empty.getSessionFile()!,
    [empty.getHeader(), ...empty.getEntries()].map((entry) => JSON.stringify(entry)).join("\n") +
      "\n",
  );
  expect(
    (await post({ kind: "session", cwd, sessionFile: empty.getSessionFile(), pinned: true }))
      .status,
  ).toBe(200);
  expect(
    (await post({ kind: "session", cwd, sessionFile: empty.getSessionFile(), pinned: false }))
      .status,
  ).toBe(200);
  expect(
    (await post({ kind: "session", cwd: root, sessionFile: firstFile, pinned: true })).status,
  ).toBe(422);
  expect((await post({ kind: "session", cwd, sessionFile: firstFile, pinned: true })).status).toBe(
    200,
  );
  expect((await post({ kind: "session", cwd, sessionFile: secondFile, pinned: true })).status).toBe(
    200,
  );
  expect((await post({ kind: "move", sessionFile: secondFile, direction: "up" })).status).toBe(200);
  expect((await post({ kind: "move", sessionFile: secondFile, direction: "up" })).status).toBe(409);
  expect(
    (await post({ kind: "session", cwd: "relative", sessionFile: firstFile, pinned: true })).status,
  ).toBe(400);
  const saved = (await loadSettings(root)).settings;
  expect(saved.composer).toEqual({ sendKey: "ctrl-enter" });
  expect(saved.navigation).toEqual({
    pinnedDirectories: [cwd],
    pinnedSessions: [
      { cwd, sessionFile: secondFile },
      { cwd, sessionFile: firstFile },
    ],
  });
  expect(published).toBe(6);
  expect(errors).toEqual([]);
  const path = join(root, "settings.toml");
  const external = `${await readFile(path, "utf8")}\n# External edit\n`;
  await writeFile(path, external);
  const conflict = await post({ kind: "directory", cwd, pinned: false });
  expect(conflict.status).toBe(500);
  expect(await conflict.text()).toContain("changed outside Goldfinch");
  expect(await readFile(path, "utf8")).toBe(external);
  expect(store.settings.navigation).toEqual(saved.navigation);
});

it("publishes pin changes through the foundation stream", async () => {
  const { root, cwd } = await fixture(false);
  const store = await loadSettings(root);
  const errors: Error[] = [];
  const unused = async () => {
    throw new Error("Unexpected settings action");
  };
  const handler = createFoundationHandler(
    () => ({ type: "foundation-state", appVersion: "1", settings: store.settings }),
    () => "http://127.0.0.1:1234",
    (error) => errors.push(error),
    unused,
    root,
    unused,
    unused,
    (navigation) => store.save({ ...store.settings, navigation }),
    unused,
  );
  const reader = (await handler.app.request("http://127.0.0.1:1234/api/events")).body!.getReader();
  try {
    const nextEvent = eventReader(reader);
    await nextEvent();
    await nextEvent();
    const response = await handler.app.request("http://127.0.0.1:1234/api/settings/navigation", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind: "directory", cwd, pinned: true }),
    });
    expect(response.status).toBe(200);
    const event = await nextEvent();
    expect(event).toContain('"pinnedDirectories"');
    expect(event).toContain(JSON.stringify(cwd).slice(1, -1));
    expect(errors).toEqual([]);
  } finally {
    await reader.cancel();
    await handler.close();
  }
});
