import { constants, copyFileSync, existsSync, mkdirSync, statSync, unlinkSync } from "node:fs";
import { basename, join, parse, resolve } from "node:path";
import { parseSessionEntries, SessionManager } from "@earendil-works/pi-coding-agent";
import { isErrorCode } from "../../../storage/atomic-file";
import { inspectSessionFile, samePath } from "../../sessions/manager";

export function prepareSessionImport(
  current: Pick<SessionManager, "getCwd" | "getSessionDir">,
  path: string,
  assertAvailable: (id: string, cwd: string, sessionFile: string) => void,
) {
  const source = resolve(current.getCwd(), path);
  if (!statSync(source, { throwIfNoEntry: false })) throw new Error(`File not found: ${source}`);
  const imported = inspectSessionFile({ parseSessionEntries }, source);
  try {
    if (!statSync(imported.cwd).isDirectory()) throw new Error("Not a directory");
  } catch (error) {
    throw new Error(`Cannot open working directory ${imported.cwd}`, { cause: error });
  }
  const directory = samePath(current.getCwd(), imported.cwd)
    ? current.getSessionDir()
    : SessionManager.create(imported.cwd).getSessionDir();
  const originalDestination = join(directory, basename(source));
  if (samePath(source, originalDestination)) {
    assertAvailable(imported.id, imported.cwd, source);
    return { cwd: imported.cwd, sessionFile: source };
  }
  mkdirSync(directory, { recursive: true });
  const { name, ext } = parse(originalDestination);
  let destination = originalDestination;
  for (let suffix = 1; ; suffix++) {
    if (existsSync(destination)) {
      destination = join(directory, `${name}-${suffix}${ext}`);
      continue;
    }
    try {
      copyFileSync(source, destination, constants.COPYFILE_EXCL);
      break;
    } catch (error) {
      if (!isErrorCode(error, "EEXIST")) throw error;
      destination = join(directory, `${name}-${suffix}${ext}`);
    }
  }
  try {
    const copied = inspectSessionFile({ parseSessionEntries }, destination);
    if (JSON.stringify(copied.entries) !== JSON.stringify(imported.entries))
      throw new Error("The import file changed while it was being copied.");
    assertAvailable(copied.id, copied.cwd, destination);
    return { cwd: copied.cwd, sessionFile: destination };
  } catch (error) {
    try {
      unlinkSync(destination);
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        `Cannot validate or remove the imported copy at ${destination}.`,
      );
    }
    throw error;
  }
}
