import { randomUUID } from "node:crypto";
import { join } from "node:path";
import {
  validateNotificationDraft,
  validateNotificationHistory,
  type NotificationDraft,
} from "contracts";
import { isErrorCode, readUtf8, replaceFile } from "../../storage/atomic-file";

export function createNotificationHistory(dataRoot: string, onChange: () => void = () => {}) {
  const path = join(dataRoot, "notifications.json");
  let pending: Promise<void> = Promise.resolve();

  async function read() {
    let text: string;
    try {
      text = await readUtf8(path);
    } catch (error) {
      if (isErrorCode(error, "ENOENT")) return { entries: [] };
      throw new Error("Cannot read notification history.", { cause: error });
    }
    try {
      const history = validateNotificationHistory(JSON.parse(text));
      if (new Set(history.entries.map((entry) => entry.id)).size !== history.entries.length)
        throw new Error("Duplicate notification ID");
      return history;
    } catch (error) {
      throw new Error("Invalid notification history.", { cause: error });
    }
  }

  function serialize<T>(operation: () => Promise<T>): Promise<T> {
    const result = pending.then(operation);
    pending = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  async function write(history: Awaited<ReturnType<typeof read>>) {
    try {
      await replaceFile(path, JSON.stringify(history));
    } catch (error) {
      throw new Error("Cannot save notification history.", { cause: error });
    }
    onChange();
  }

  return {
    load: () => serialize(read),
    drain: () => pending,
    append: (draft: NotificationDraft) =>
      serialize(async () => {
        validateNotificationDraft(draft);
        const history = await read();
        const entry = { ...draft, id: randomUUID(), createdAt: new Date().toISOString() };
        history.entries = [...history.entries, entry].slice(-200);
        await write(history);
        return entry;
      }),
    remove: (id: string) =>
      serialize(async () => {
        const history = await read();
        const entries = history.entries.filter((entry) => entry.id !== id);
        if (entries.length === history.entries.length) return;
        await write({ entries });
      }),
    clear: () =>
      serialize(async () => {
        const history = await read();
        if (history.entries.length) await write({ entries: [] });
      }),
  };
}
