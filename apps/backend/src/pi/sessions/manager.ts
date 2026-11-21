import { readFileSync, statSync } from "node:fs";
import { stat } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { getAgentDir, SettingsManager } from "@earendil-works/pi-coding-agent";
import type * as Pi from "@earendil-works/pi-coding-agent";
import { isErrorCode } from "../../storage/atomic-file";

export function pathKey(path: string): string {
  return process.platform === "win32" ? resolve(path).toLowerCase() : resolve(path);
}

export function samePath(first: string, second: string): boolean {
  return pathKey(first) === pathKey(second);
}

export function hasConversationMessages(manager: Pick<Pi.SessionManager, "getEntries">): boolean {
  return manager
    .getEntries()
    .some(
      (entry) =>
        entry.type === "message" &&
        (entry.message.role === "user" ||
          entry.message.role === "assistant" ||
          entry.message.role === "bashExecution"),
    );
}

export function hasUsage(manager: Pick<Pi.SessionManager, "getEntries">): boolean {
  return manager.getEntries().some((entry) => entry.type === "usage");
}

export async function assertFinishedSession(
  sdk: Pick<typeof Pi, "parseSessionEntries">,
  manager: Pi.SessionManager,
  existedAtOpen: boolean,
) {
  const sessionFile = manager.getSessionFile();
  if (!sessionFile) return;
  let exists: boolean;
  try {
    if (!(await stat(sessionFile)).isFile()) throw new Error("Not a file");
    exists = true;
  } catch (error) {
    if (!isErrorCode(error, "ENOENT")) {
      throw new Error(`Cannot inspect Pi session ${sessionFile}`, { cause: error });
    }
    exists = false;
  }
  if (!exists && (existedAtOpen || hasConversationMessages(manager) || hasUsage(manager))) {
    throw new Error(`Cannot find Pi session ${sessionFile}; its history may have been lost`);
  }
  if (exists && hasUsage(manager)) assertRetainedHistory(sdk, manager, existedAtOpen);
  return exists;
}

export function retainedHistory(records: Iterable<{ manager: Pi.SessionManager }>) {
  return [...records].map(({ manager }) => ({
    cwd: manager.getCwd(),
    sessionFile: manager.getSessionFile(),
    hasMessages: hasConversationMessages(manager),
  }));
}

export function inspectSessionFile(
  sdk: Pick<typeof Pi, "parseSessionEntries">,
  sessionFile: string,
) {
  if (!statSync(sessionFile).isFile()) throw new Error(`Not a session file: ${sessionFile}`);
  const content = readFileSync(sessionFile, "utf8");
  const lines = content.split("\n").filter((line) => line.trim());
  const entries: unknown[] = sdk.parseSessionEntries(content);
  if (entries.length !== lines.length) {
    throw new Error(`Invalid JSON in session file: ${sessionFile}`);
  }
  const header = entries[0];
  if (
    !header ||
    typeof header !== "object" ||
    !("type" in header) ||
    header.type !== "session" ||
    !("id" in header) ||
    typeof header.id !== "string" ||
    !header.id ||
    !("cwd" in header) ||
    typeof header.cwd !== "string" ||
    !isAbsolute(header.cwd)
  ) {
    throw new Error(`Invalid session header: ${sessionFile}`);
  }
  if (
    entries.some(
      (entry) =>
        !entry || typeof entry !== "object" || !("type" in entry) || typeof entry.type !== "string",
    )
  ) {
    throw new Error(`Invalid session entry: ${sessionFile}`);
  }
  return { cwd: header.cwd, id: header.id, entries };
}

export function assertRetainedHistory(
  sdk: Pick<typeof Pi, "parseSessionEntries">,
  manager: Pi.SessionManager,
  existedAtOpen: boolean,
) {
  const file = manager.getSessionFile();
  if (!file) return;
  try {
    if (!existedAtOpen && !hasConversationMessages(manager)) {
      try {
        statSync(file);
      } catch (error) {
        if (isErrorCode(error, "ENOENT")) return;
        throw error;
      }
    }
    const header = inspectSessionFile(sdk, file);
    if (
      header.id !== manager.getSessionId() ||
      !samePath(header.cwd, manager.getCwd()) ||
      JSON.stringify(header.entries[0]) !== JSON.stringify(manager.getHeader()) ||
      JSON.stringify(header.entries.slice(1)) !== JSON.stringify(manager.getEntries())
    ) {
      throw new Error("Session history differs from the retained runtime.");
    }
  } catch (error) {
    throw new Error(
      "The retained session file changed or is unavailable. Restart before reopening it; restore it first if missing.",
      { cause: error },
    );
  }
}

export function configuredSessionDirectory(cwd: string): string | undefined {
  const environment = process.env.PI_CODING_AGENT_SESSION_DIR;
  const settings = environment
    ? SettingsManager.inMemory({ sessionDir: environment })
    : SettingsManager.create(cwd, getAgentDir());
  const errors = settings.drainErrors();
  if (errors.length) {
    throw new Error(
      errors
        .map(({ scope, error }) => `Cannot load ${scope} Pi settings: ${error.message}`)
        .join("\n"),
    );
  }
  const configured = settings.getSessionDir();
  return configured ? resolve(cwd, configured) : undefined;
}

export function createSessionManager(
  sdk: Pick<typeof Pi, "SessionManager" | "parseSessionEntries">,
  cwd: string,
  sessionFile?: string,
  sessionDir?: string,
) {
  if (!statSync(cwd).isDirectory()) throw new Error(`Not a working directory: ${cwd}`);
  if (sessionFile && !samePath(inspectSessionFile(sdk, sessionFile).cwd, cwd)) {
    throw new Error(`Session working directory does not match: ${sessionFile}`);
  }
  return sessionFile
    ? sdk.SessionManager.open(sessionFile, sessionDir, cwd)
    : sdk.SessionManager.create(cwd, sessionDir);
}

export async function resolveSwitch(
  sdk: Pick<typeof Pi, "SessionManager" | "parseSessionEntries">,
  { cwd, sessionFile }: { cwd: string; sessionFile?: string },
  retained: Pi.SessionManager | undefined,
  loadUnsent: () => Promise<{ cwd: string; sessionFile: string; draft: string } | null>,
) {
  if (retained) return { manager: retained, restored: false };
  if (sessionFile) {
    try {
      statSync(sessionFile);
    } catch (error) {
      if (!isErrorCode(error, "ENOENT")) throw error;
      const draftSource = await loadUnsent();
      if (
        draftSource &&
        samePath(draftSource.cwd, cwd) &&
        samePath(draftSource.sessionFile, sessionFile)
      ) {
        return {
          manager: createSessionManager(sdk, cwd, undefined, configuredSessionDirectory(cwd)),
          restored: false,
          draftSource,
        };
      }
    }
  }
  return {
    manager: createSessionManager(sdk, cwd, sessionFile, configuredSessionDirectory(cwd)),
    restored: Boolean(sessionFile),
  };
}
