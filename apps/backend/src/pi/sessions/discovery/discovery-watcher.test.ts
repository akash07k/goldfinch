import { afterEach, expect, it } from "bun:test";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { discoverSessions } from "./discovery";
import { watchSessionDiscovery } from "./discovery-watcher";
import { cleanupFixtures, fixture } from "../../test-fixture";

afterEach(cleanupFixtures);

it("refreshes when a session file is created externally", async () => {
  const { root, cwd, agentDir } = await fixture(false);
  const sessions = join(root, "sessions");
  await mkdir(sessions);
  const initial = Promise.withResolvers<void>();
  const changed = Promise.withResolvers<void>();
  const errors: Error[] = [];
  const watcher = watchSessionDiscovery(
    () =>
      discoverSessions({
        defaultRoot: join(agentDir, "sessions"),
        customRoots: [sessions],
        now: new Date(),
      }),
    (snapshot) => {
      initial.resolve();
      if (snapshot.directories.some((directory) => directory.sessions.length === 1)) {
        changed.resolve();
      }
    },
    (error) => errors.push(error),
  );
  try {
    await initial.promise;
    const external = SessionManager.create(cwd, sessions);
    external.appendMessage({ role: "user", content: "external", timestamp: Date.now() });
    await Promise.race([
      changed.promise,
      Bun.sleep(5000).then(() => {
        throw new Error("Session watcher did not refresh");
      }),
    ]);
    expect(errors).toEqual([]);
  } finally {
    await watcher.close();
  }
});

it("rescans periodically even without a watchable root and stops after close", async () => {
  const rescanned = Promise.withResolvers<void>();
  let count = 0;
  const errors: Error[] = [];
  const watcher = watchSessionDiscovery(
    async () => {
      count++;
      return { directories: [], errors: [], roots: [] };
    },
    () => {
      if (count >= 2) rescanned.resolve();
    },
    (error) => errors.push(error),
    30,
  );
  await Promise.race([
    rescanned.promise,
    Bun.sleep(3000).then(() => {
      throw new Error("Fallback scan did not run");
    }),
  ]);
  await watcher.close();
  const stoppedAt = count;
  await Bun.sleep(80);
  expect(count).toBe(stoppedAt);
  expect(errors).toEqual([]);
});
