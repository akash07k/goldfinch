import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
  ProjectTrustStore as PiProjectTrustStore,
  type ProjectTrustDecision,
  type ProjectTrustStoreEntry,
  type ProjectTrustUpdate,
} from "@earendil-works/pi-coding-agent";
import lockfile from "proper-lockfile";

type TrustData = Record<string, ProjectTrustDecision>;

export class ProjectTrustConflictError extends Error {
  constructor(path: string, trustPath: string) {
    super(
      `Conflicting trust decisions for ${path}; reconcile the matching entries in ${trustPath} before continuing.`,
    );
  }
}

function isErrorCode(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === code;
}

function canonicalPath(path: string): string {
  const absolute = resolve(path);
  try {
    return realpathSync.native(absolute);
  } catch (error) {
    if (isErrorCode(error, "ENOENT") || isErrorCode(error, "ENOTDIR")) return absolute;
    throw new Error(`Cannot resolve trust-store path ${absolute}`, { cause: error });
  }
}

function readTrustFile(path: string): TrustData {
  let contents: string;
  try {
    contents = readFileSync(path, "utf8");
  } catch (error) {
    if (isErrorCode(error, "ENOENT")) return {};
    throw new Error(`Failed to read trust store ${path}`, { cause: error });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(contents.replace(/^\uFEFF/, ""));
  } catch (error) {
    throw new Error(`Failed to read trust store ${path}`, { cause: error });
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
    throw new Error(`Invalid trust store ${path}: expected an object`);
  const entries = Object.entries(parsed);
  for (const [key, value] of entries) {
    if (value !== true && value !== false && value !== null)
      throw new Error(
        `Invalid trust store ${path}: value for ${JSON.stringify(key)} must be true, false, or null`,
      );
  }
  return Object.fromEntries(entries);
}

function withTrustLock<T>(path: string, operation: () => T): T {
  const trustDir = dirname(path);
  mkdirSync(trustDir, { recursive: true });
  let release: (() => void) | undefined;
  for (let attempt = 0; attempt < 10; attempt++) {
    try {
      release = lockfile.lockSync(trustDir, { realpath: false, lockfilePath: `${path}.lock` });
      break;
    } catch (error) {
      if (!isErrorCode(error, "ELOCKED") || attempt === 9) throw error;
      Bun.sleepSync(20);
    }
  }
  if (!release) throw new Error(`Failed to acquire trust-store lock ${path}.lock`);
  try {
    return operation();
  } finally {
    release();
  }
}

function matchingKeys(data: TrustData, path: string): string[] {
  const key = canonicalPath(path).toLowerCase();
  return Object.keys(data).filter((entry) => canonicalPath(entry).toLowerCase() === key);
}

export class ProjectTrustStore {
  private readonly piStore: PiProjectTrustStore;
  private readonly trustPath: string;

  constructor(agentDir: string) {
    this.piStore = new PiProjectTrustStore(agentDir);
    this.trustPath = join(resolve(agentDir), "trust.json");
  }

  get(cwd: string): ProjectTrustDecision {
    return this.getEntry(cwd)?.decision ?? null;
  }

  getEntry(cwd: string): ProjectTrustStoreEntry | null {
    if (process.platform !== "win32") return this.piStore.getEntry(cwd);
    return withTrustLock(this.trustPath, () => {
      const data = readTrustFile(this.trustPath);
      let current = canonicalPath(cwd);
      while (true) {
        const keys = matchingKeys(data, current).filter((key) => data[key] !== null);
        const key = keys[0];
        if (key !== undefined) {
          const decision = data[key];
          if (keys.some((entry) => data[entry] !== decision))
            throw new ProjectTrustConflictError(current, this.trustPath);
          if (decision === true || decision === false) return { path: key, decision };
        }
        const parent = dirname(current);
        if (parent === current) return null;
        current = parent;
      }
    });
  }

  set(cwd: string, decision: ProjectTrustDecision): void {
    this.setMany([{ path: cwd, decision }]);
  }

  setMany(updates: ProjectTrustUpdate[]): void {
    if (process.platform !== "win32") {
      this.piStore.setMany(updates);
      return;
    }
    withTrustLock(this.trustPath, () => {
      const data = readTrustFile(this.trustPath);
      for (const { path, decision } of updates) {
        for (const key of matchingKeys(data, path)) {
          if (decision === null) delete data[key];
          else data[key] = decision;
        }
        if (decision !== null) data[canonicalPath(path)] = decision;
      }
      const sorted = Object.fromEntries(
        Object.keys(data)
          .sort()
          .map((key) => [key, data[key]]),
      );
      writeFileSync(this.trustPath, `${JSON.stringify(sorted, null, 2)}\n`, "utf8");
    });
  }
}
