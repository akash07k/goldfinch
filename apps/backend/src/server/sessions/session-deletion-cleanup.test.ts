import { afterEach, expect, it } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ProjectTrustStore, SessionManager } from "@earendil-works/pi-coding-agent";
import { createSessionVisits } from "../../pi/sessions/discovery/session-visits";
import { cleanupFixtures, fixture } from "../../pi/test-fixture";
import { loadSettings } from "../../settings/settings";
import { createFoundationHandler } from "../foundation";

afterEach(cleanupFixtures);

it.each(["selected", "background"] as const)(
  "cleans up a deleted %s session without touching legacy data",
  async (position) => {
    const { root, cwd, agentDir } = await fixture();
    new ProjectTrustStore(agentDir).set(cwd, true);
    const target = SessionManager.create(cwd, join(root, "target"));
    const other = SessionManager.create(cwd, join(root, "other"));
    target.appendMessage({ role: "user", content: "Target history", timestamp: Date.now() });
    other.appendMessage({ role: "user", content: "Other history", timestamp: Date.now() });
    const targetFile = target.getSessionFile()!;
    const otherFile = other.getSessionFile()!;
    const legacy = join(root, "deletion-recovery.json");
    await writeFile(legacy, "old recovery data");
    const settings = await loadSettings(root);
    await settings.save({
      ...settings.settings,
      navigation: {
        pinnedDirectories: [cwd],
        pinnedSessions: [
          { cwd, sessionFile: targetFile },
          { cwd, sessionFile: otherFile },
        ],
      },
    });
    const errors: Error[] = [];
    const unused = async () => {
      throw new Error("Unexpected settings action");
    };
    const app = createFoundationHandler(
      () => ({ type: "foundation-state", appVersion: "1", settings: settings.settings }),
      () => "http://127.0.0.1:1234",
      (error) => errors.push(error),
      unused,
      root,
      unused,
      unused,
      (navigation) => settings.save({ ...settings.settings, navigation }),
      unused,
    );
    const post = (path: string, value: unknown) =>
      app.app.request(`http://127.0.0.1:1234/api/conversation/${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(value),
      });
    async function open(sessionFile: string) {
      expect((await post("open", { cwd, sessionFile })).status).toBe(202);
      for (let count = 0; count < 200; count++) {
        const session = app.conversation.snapshot().session;
        if (session?.sessionFile === sessionFile && session.status === "ready") return;
        await Bun.sleep(5);
      }
      throw new Error("Session did not become ready.");
    }
    try {
      if (position === "background") {
        await open(targetFile);
        await open(otherFile);
      } else {
        await open(otherFile);
        await open(targetFile);
      }
      const identity = { cwd, sessionFile: targetFile, sessionId: target.getSessionId() };
      const prepared = await post("deletion", { action: "prepare", ...identity });
      expect(prepared.status).toBe(202);
      const { token } = (await prepared.json()) as { token: string };
      for (let count = 0; count < 200; count++) {
        if (app.conversation.deletionStatus(token).status !== "pending") break;
        await Bun.sleep(5);
      }
      expect(app.conversation.deletionStatus(token).status).toBe("ready");
      expect(
        (await post("deletion", { action: "delete-permanently", token, ...identity })).status,
      ).toBe(200);
      expect(await Bun.file(targetFile).exists()).toBe(false);
      expect(app.conversation.hasRetained(target.getSessionId())).toBe(false);
      expect(app.conversation.snapshot().session?.sessionId ?? null).toBe(
        position === "background" ? other.getSessionId() : null,
      );
      expect(await createSessionVisits(root).load()).toEqual([{ cwd, sessionFile: otherFile }]);
      expect(settings.settings.navigation?.pinnedSessions).toEqual([
        { cwd, sessionFile: otherFile },
      ]);
      expect(await readFile(legacy, "utf8")).toBe("old recovery data");
      expect(errors).toEqual([]);
    } finally {
      await app.close();
    }
  },
);
