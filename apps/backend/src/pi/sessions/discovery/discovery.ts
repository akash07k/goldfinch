import { readdir, stat } from "node:fs/promises";
import type { Dirent } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { SessionManager, SettingsManager, type SessionInfo } from "@earendil-works/pi-coding-agent";
import { isErrorCode } from "../../../storage/atomic-file";
import { pathKey } from "../manager";

type DiscoveryError = {
  path: string;
  kind: "storage-root" | "invalid-session" | "working-directory";
  message: string;
};

type DiscoverySession = Omit<SessionInfo, "allMessagesText">;

type DirectorySessions = {
  cwd: string;
  sessions: DiscoverySession[];
  today: DiscoverySession[];
  yesterday: DiscoverySession[];
  last7Days: DiscoverySession[];
  last15Days: DiscoverySession[];
  last30Days: DiscoverySession[];
};

const maxFirstMessageBytes = 32 * 1024;

function firstMessagePreview(value: string) {
  const fits = (text: string) =>
    Buffer.byteLength(JSON.stringify({ firstMessage: text }), "utf8") <= maxFirstMessageBytes;
  if (value.length <= maxFirstMessageBytes && fits(value)) return value;
  let low = 0;
  let high = Math.min(value.length, maxFirstMessageBytes);
  let end = 0;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const previous = value.charCodeAt(middle - 1);
    const next = value.charCodeAt(middle);
    const boundary =
      previous >= 0xd800 && previous <= 0xdbff && next >= 0xdc00 && next <= 0xdfff
        ? middle - 1
        : middle;
    if (fits(`${value.slice(0, boundary)}...`)) {
      end = boundary;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  return `${value.slice(0, end)}...`;
}

function localDay(value: Date): number {
  return Date.UTC(value.getFullYear(), value.getMonth(), value.getDate()) / 86_400_000;
}

export async function discoverSessions(options: {
  defaultRoot: string;
  customRoots: string[];
  agentDir?: string;
  knownCwds?: string[];
  environmentSessionDir?: string;
  now: Date;
}): Promise<{ directories: DirectorySessions[]; errors: DiscoveryError[]; roots: string[] }> {
  const errors: DiscoveryError[] = [];
  const directories: DirectorySessions[] = [];
  const groups = new Map<string, DirectorySessions>();
  const visitedDirectories = new Set<string>();
  const visitedChildren = new Set<string>();
  const visitedFiles = new Set<string>();
  const roots = new Map<string, string>([[pathKey(options.defaultRoot), options.defaultRoot]]);

  async function scan(directory: string, includeChildren = false) {
    const key = pathKey(directory);
    roots.set(key, directory);
    const visited = visitedDirectories.has(key);
    if (visited && (!includeChildren || visitedChildren.has(key))) return;
    visitedDirectories.add(key);
    if (includeChildren) visitedChildren.add(key);
    let entries: Dirent[];
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch {
      errors.push({
        path: directory,
        kind: "storage-root",
        message: "Cannot read session storage.",
      });
      return;
    }

    const listed = new Map(
      (visited ? [] : await SessionManager.listAll(directory)).map((session) => [
        pathKey(session.path),
        session,
      ]),
    );
    for (const entry of visited ? [] : entries.filter((entry) => entry.name.endsWith(".jsonl"))) {
      const path = resolve(directory, entry.name);
      if (visitedFiles.has(pathKey(path))) continue;
      visitedFiles.add(pathKey(path));
      // Pi lists only files with a session header; the listing already parsed them.
      let session = listed.get(pathKey(path));
      if (
        !session ||
        typeof session.id !== "string" ||
        !session.id ||
        !isAbsolute(session.cwd) ||
        !Number.isFinite(session.modified.getTime())
      ) {
        errors.push({ path, kind: "invalid-session", message: "Cannot read or validate session." });
        continue;
      }
      if (
        session.parentSessionPath !== undefined &&
        (typeof session.parentSessionPath !== "string" || !session.parentSessionPath)
      ) {
        errors.push({ path, kind: "invalid-session", message: "Invalid parent session path." });
        session = { ...session, parentSessionPath: undefined };
      }
      let group = groups.get(pathKey(session.cwd));
      if (!group) {
        group = {
          cwd: session.cwd,
          sessions: [],
          today: [],
          yesterday: [],
          last7Days: [],
          last15Days: [],
          last30Days: [],
        };
        groups.set(pathKey(session.cwd), group);
        directories.push(group);
        try {
          if (!(await stat(group.cwd)).isDirectory()) throw new Error("Not a directory");
        } catch {
          errors.push({
            path: group.cwd,
            kind: "working-directory",
            message: "Cannot access the session working directory.",
          });
        }
      }
      const { allMessagesText: _allMessagesText, ...details } = session;
      const preview = { ...details, firstMessage: firstMessagePreview(session.firstMessage) };
      group.sessions.push(preview);
      const age = localDay(options.now) - localDay(preview.modified);
      if (age === 0) group.today.push(preview);
      else if (age === 1) group.yesterday.push(preview);
      else if (age >= 2 && age <= 6) group.last7Days.push(preview);
      else if (age >= 7 && age <= 14) group.last15Days.push(preview);
      else if (age >= 15 && age <= 29) group.last30Days.push(preview);
    }
    if (includeChildren) {
      for (const entry of entries) {
        if (entry.isDirectory()) await scan(join(directory, entry.name));
      }
    }
  }

  try {
    const entries = await readdir(options.defaultRoot, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory() || entry.isSymbolicLink()) {
        await scan(join(options.defaultRoot, entry.name));
      }
    }
  } catch (error) {
    if (!isErrorCode(error, "ENOENT")) {
      errors.push({
        path: options.defaultRoot,
        kind: "storage-root",
        message: "Cannot read Pi session storage.",
      });
    }
  }
  for (const root of options.customRoots) {
    if (isAbsolute(root)) await scan(root, true);
    else
      errors.push({
        path: root,
        kind: "storage-root",
        message: "Session storage roots must be absolute.",
      });
  }

  if (options.agentDir) {
    const agentDir = options.agentDir;
    roots.set(pathKey(agentDir), agentDir);
    const global = SettingsManager.create(agentDir, agentDir, { projectTrusted: false });
    const knownCwds: string[] = [];
    const knownKeys = new Set<string>();
    function addKnownCwd(cwd: string) {
      if (!knownKeys.has(pathKey(cwd))) {
        knownKeys.add(pathKey(cwd));
        knownCwds.push(cwd);
      }
    }
    function settingsErrors(manager: SettingsManager) {
      for (const error of manager.drainErrors()) {
        const path = error.path ?? agentDir;
        if (
          !errors.some(
            (entry) => entry.kind === "storage-root" && pathKey(entry.path) === pathKey(path),
          )
        ) {
          errors.push({ path, kind: "storage-root", message: "Cannot read Pi settings." });
        }
      }
    }
    function configuredDirectory(manager: SettingsManager, path: string): string | undefined {
      try {
        return manager.getSessionDir();
      } catch {
        errors.push({
          path,
          kind: "storage-root",
          message: "Invalid Pi session directory setting.",
        });
        return undefined;
      }
    }
    const globalDirectory = configuredDirectory(global, join(agentDir, "settings.json"));
    settingsErrors(global);
    const environmentDirectory = options.environmentSessionDir
      ? configuredDirectory(
          SettingsManager.inMemory({ sessionDir: options.environmentSessionDir }),
          options.environmentSessionDir,
        )
      : undefined;
    for (const cwd of options.knownCwds ?? []) addKnownCwd(cwd);
    for (const group of directories) addKnownCwd(group.cwd);
    for (const directory of [globalDirectory, environmentDirectory]) {
      if (directory && isAbsolute(directory)) await scan(directory);
    }
    for (const group of directories) addKnownCwd(group.cwd);
    for (const cwd of knownCwds) {
      const projectSettings = join(cwd, ".pi");
      roots.set(pathKey(projectSettings), projectSettings);
      const settings = SettingsManager.create(cwd, agentDir);
      const projectDirectory = configuredDirectory(settings, join(cwd, ".pi", "settings.json"));
      settingsErrors(settings);
      for (const directory of [globalDirectory, environmentDirectory, projectDirectory]) {
        if (directory) await scan(isAbsolute(directory) ? directory : resolve(cwd, directory));
      }
      for (const group of directories) addKnownCwd(group.cwd);
    }
    if (knownCwds.length === 0) {
      for (const directory of [globalDirectory, environmentDirectory]) {
        if (directory && !isAbsolute(directory)) {
          errors.push({
            path: directory,
            kind: "storage-root",
            message: "A working directory is needed to resolve this Pi session directory.",
          });
        }
      }
    }
  }
  for (const group of directories) {
    for (const sessions of [
      group.sessions,
      group.today,
      group.yesterday,
      group.last7Days,
      group.last15Days,
      group.last30Days,
    ]) {
      sessions.sort((first, second) => second.modified.getTime() - first.modified.getTime());
    }
  }
  directories.sort((first, second) => first.cwd.localeCompare(second.cwd));
  return { directories, errors, roots: [...roots.values()] };
}
