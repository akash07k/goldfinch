import { afterEach, expect, it } from "bun:test";
import { rejects } from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { cleanupFixtures, fixture } from "../../pi/test-fixture";
import { createNotificationHistory } from "./notification-history";

afterEach(cleanupFixtures);

it("serializes concurrent writes, retains the latest 200, and shares clearing across restarts", async () => {
  const { root } = await fixture(false);
  let changes = 0;
  const history = createNotificationHistory(root, () => changes++);
  expect(await history.load()).toEqual({ entries: [] });
  await Promise.all(
    Array.from({ length: 201 }, (_, index) =>
      history.append({
        source: index % 2 ? "frontend" : "backend",
        kind: "info",
        message: `Notification ${index}`,
      }),
    ),
  );
  const restarted = createNotificationHistory(root);
  const { entries } = await restarted.load();
  expect(entries).toHaveLength(200);
  expect(entries[0]?.message).toBe("Notification 1");
  expect(entries.at(-1)?.message).toBe("Notification 200");
  expect(new Set(entries.map((entry) => entry.id)).size).toBe(200);
  await history.remove(entries[0]!.id);
  expect((await restarted.load()).entries).toEqual(entries.slice(1));
  expect(changes).toBe(202);
});

it("clears entries in order while preserving later appends", async () => {
  const { root } = await fixture(false);
  let changes = 0;
  const history = createNotificationHistory(root, () => changes++);
  const before = history.append({ source: "backend", kind: "info", message: "Before" });
  const cleared = history.clear();
  const after = history.append({ source: "backend", kind: "info", message: "After" });
  await Promise.all([before, cleared, after]);
  expect(
    (await createNotificationHistory(root).load()).entries.map((entry) => entry.message),
  ).toEqual(["After"]);
  expect(changes).toBe(3);
});

it("preserves invalid history and does not report failed writes as changes", async () => {
  const { root } = await fixture(false);
  const path = join(root, "notifications.json");
  const invalid = "{";
  await writeFile(path, invalid);
  let changes = 0;
  const history = createNotificationHistory(root, () => changes++);
  await rejects(history.load(), /Invalid notification history/);
  await rejects(
    history.append({ source: "backend", kind: "error", message: "Failed" }),
    /Invalid notification history/,
  );
  await rejects(history.clear(), /Invalid notification history/);
  expect(await readFile(path, "utf8")).toBe(invalid);
  await rejects(
    createNotificationHistory(join(root, "missing"), () => changes++).append({
      source: "frontend",
      kind: "error",
      message: "Failed",
    }),
    /Cannot save notification history/,
  );
  expect(changes).toBe(0);
});
