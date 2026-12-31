import { afterEach, expect, it } from "bun:test";
import { readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { createSessionVisits } from "../../pi/sessions/discovery/session-visits";
import { cleanupFixtures, fixture } from "../../pi/test-fixture";
import { loadSettings } from "../../settings/settings";
import { createFoundationHandler } from "../foundation";

afterEach(cleanupFixtures);

it("retries failed deletion cleanup without touching a recreated history file", async () => {
  const { root, cwd } = await fixture(false);
  const manager = SessionManager.create(cwd, join(root, "sessions"));
  manager.appendMessage({ role: "user", content: "History", timestamp: 1 });
  const sessionFile = manager.getSessionFile()!;
  const settings = await loadSettings(root);
  await settings.save({
    ...settings.settings,
    navigation: { pinnedDirectories: [cwd], pinnedSessions: [{ cwd, sessionFile }] },
  });

  await createSessionVisits(root).record({ cwd, sessionFile });
  let failPins = true;
  const unused = async () => {
    throw new Error("Unexpected settings action");
  };
  const app = createFoundationHandler(
    () => ({ type: "foundation-state", appVersion: "1", settings: settings.settings }),
    () => "http://127.0.0.1:1234",
    (error) => {
      throw error;
    },
    unused,
    root,
    unused,
    unused,
    async (navigation) => {
      if (failPins) throw new Error("Cannot save pins");
      return settings.save({ ...settings.settings, navigation });
    },
    unused,
  );
  const identity = { cwd, sessionFile, sessionId: manager.getSessionId() };
  const post = (body: object) =>
    app.app.request("http://127.0.0.1:1234/api/conversation/deletion", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  try {
    const prepared = await post({ action: "prepare", ...identity });
    expect(prepared.status).toBe(202);
    const { token } = (await prepared.json()) as { token: string };
    expect((await post({ action: "retry-cleanup", token: "wrong" })).status).toBe(422);
    const deleted = await post({ action: "delete-permanently", ...identity, token });
    expect(deleted.status).toBe(422);
    expect(await deleted.text()).toMatch(/permanently deleted.*Cannot save pins/i);
    expect(await Bun.file(sessionFile).exists()).toBe(false);
    expect(app.conversation.deletionStatus(token).status).toBe("cleanup-failed");
    failPins = false;
    await writeFile(sessionFile, "Recreated session");
    const retry = await post({ action: "retry-cleanup", token });
    expect(retry.status).toBe(422);
    expect(await readFile(sessionFile, "utf8")).toBe("Recreated session");
    await unlink(sessionFile);
    expect((await post({ action: "retry-cleanup", token })).status).toBe(200);
    app.conversation.prepareQuit();
    await expect(app.prepareDraftQuit()).resolves.toBeUndefined();
    app.conversation.cancelQuit();
    expect(await createSessionVisits(root).load()).toEqual([]);
    expect(settings.settings.navigation?.pinnedSessions).toEqual([]);
    expect(() => app.conversation.deletionStatus(token)).toThrow();
  } finally {
    await app.close();
  }
});

it("reports invalid visit data during deletion cleanup and retries after it is restored", async () => {
  const { root, cwd } = await fixture(false);
  const manager = SessionManager.create(cwd, join(root, "sessions"));
  manager.appendMessage({ role: "user", content: "History", timestamp: 1 });
  const sessionFile = manager.getSessionFile()!;
  await createSessionVisits(root).record({ cwd, sessionFile });
  const visitsFile = join(root, "session-visits.toml");
  const visits = await readFile(visitsFile, "utf8");
  const settings = await loadSettings(root);
  const unused = async () => {
    throw new Error("Unexpected settings action");
  };
  const app = createFoundationHandler(
    () => ({ type: "foundation-state", appVersion: "1", settings: settings.settings }),
    () => "http://127.0.0.1:1234",
    (error) => {
      throw error;
    },
    unused,
    root,
    unused,
    unused,
    unused,
    unused,
  );
  const identity = { cwd, sessionFile, sessionId: manager.getSessionId() };
  const post = (body: object) =>
    app.app.request("http://127.0.0.1:1234/api/conversation/deletion", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  try {
    const prepared = await post({ action: "prepare", ...identity });
    expect(prepared.status).toBe(202);
    const { token } = (await prepared.json()) as { token: string };
    await writeFile(visitsFile, "invalid = [");
    const deleted = await post({ action: "delete-permanently", ...identity, token });
    expect(deleted.status).toBe(422);
    expect(await deleted.text()).toMatch(/permanently deleted.*Invalid session visits/i);
    expect(await Bun.file(sessionFile).exists()).toBe(false);
    expect(await readFile(visitsFile, "utf8")).toBe("invalid = [");
    expect(app.conversation.deletionStatus(token).status).toBe("cleanup-failed");
    await writeFile(visitsFile, visits);
    expect((await post({ action: "retry-cleanup", token })).status).toBe(200);
    expect(await createSessionVisits(root).load()).toEqual([]);
  } finally {
    await app.close();
  }
});
