import { isAbsolute, join } from "node:path";
import { validateSessionVisits, type SessionVisit } from "contracts";
import { isErrorCode, readUtf8, replaceFile } from "../../../storage/atomic-file";
import { pathKey, samePath } from "../manager";

export function createSessionVisits(dataRoot: string) {
  const path = join(dataRoot, "session-visits.toml");
  let pending: Promise<void> = Promise.resolve();

  async function read() {
    let contents: string;
    try {
      contents = await readUtf8(path);
    } catch (error) {
      if (isErrorCode(error, "ENOENT")) return [];
      throw new Error(`Cannot read session visits at ${path}`, { cause: error });
    }
    try {
      const { visits } = validateSessionVisits(Bun.TOML.parse(contents));
      const keys = new Set<string>();
      for (const visit of visits) {
        const key = pathKey(visit.sessionFile);
        if (!isAbsolute(visit.cwd) || !isAbsolute(visit.sessionFile) || keys.has(key)) {
          throw new Error("Invalid or duplicate session visit");
        }
        keys.add(key);
      }
      return visits;
    } catch (error) {
      throw new Error(`Invalid session visits at ${path}`, { cause: error });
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

  return {
    load: () => serialize(read),
    remove: (sessionFile: string) =>
      serialize(async () => {
        const visits = await read();
        const remaining = visits.filter((entry) => !samePath(entry.sessionFile, sessionFile));
        if (remaining.length === visits.length) return;
        try {
          await replaceFile(path, Bun.TOML.stringify({ visits: remaining }));
        } catch (error) {
          throw new Error(`Cannot save session visits at ${path}`, { cause: error });
        }
      }),
    record: (visit: SessionVisit, replacedFile?: string) =>
      serialize(async () => {
        if (!isAbsolute(visit.cwd) || !isAbsolute(visit.sessionFile)) {
          throw new Error("Session visit paths must be absolute");
        }
        const visits = await read();
        const next = [
          visit,
          ...visits.filter(
            (entry) =>
              !samePath(entry.sessionFile, visit.sessionFile) &&
              (!replacedFile || !samePath(entry.sessionFile, replacedFile)),
          ),
        ];
        try {
          await replaceFile(path, Bun.TOML.stringify({ visits: next }));
        } catch (error) {
          throw new Error(`Cannot save session visits at ${path}`, { cause: error });
        }
      }),
  };
}
