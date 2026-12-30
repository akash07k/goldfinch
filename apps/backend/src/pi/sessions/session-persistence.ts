import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { parseSessionEntries, type SessionManager } from "@earendil-works/pi-coding-agent";
import { assertRetainedHistory } from "./manager";

export function persistSessionHistory(
  manager: SessionManager,
  existedAtOpen: boolean,
  kind: "shell" | "usage",
) {
  if (!manager.isPersisted()) return;
  const entries = manager.getEntries();
  const hasEntry = entries.some((entry) =>
    kind === "usage"
      ? entry.type === "usage"
      : entry.type === "message" && entry.message.role === "bashExecution",
  );
  if (kind === "usage" && !hasEntry) return;
  const label = `${kind} history`;
  const file = manager.getSessionFile();
  if (!file) throw new Error(`Cannot save ${label} without a session file.`);
  // Pi does not expose a flush operation for usage-only or shell-only sessions.
  const flushed = Object.getOwnPropertyDescriptor(manager, "flushed");
  if (!flushed || typeof flushed.value !== "boolean" || !flushed.writable) {
    throw new Error(`Cannot save ${label}: Pi session persistence is unavailable or changed.`);
  }
  if (existsSync(file)) {
    if (!flushed.value) throw new Error(`Cannot save ${label}: an unexpected session file exists.`);
    assertRetainedHistory({ parseSessionEntries }, manager, existedAtOpen);
    return;
  }
  if (existedAtOpen || flushed.value) {
    throw new Error(`Cannot save ${label}: Pi session persistence is unavailable or changed.`);
  }
  const header = manager.getHeader();
  if (!header || !hasEntry) {
    throw new Error(
      `Cannot save ${label}: Pi did not record the ${kind === "shell" ? "command" : "usage"}.`,
    );
  }
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(
      file,
      [header, ...entries].map((entry) => JSON.stringify(entry)).join("\n") + "\n",
      {
        encoding: "utf8",
        flag: "wx",
      },
    );
    if (!Reflect.set(manager, "flushed", true))
      throw new Error("Cannot update Pi persistence state.");
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Cannot save ${label}: ${detail}. Check the session file before retrying.`, {
      cause: error,
    });
  }
}
