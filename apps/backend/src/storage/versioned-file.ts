import { createHash } from "node:crypto";
import { lstat, realpath } from "node:fs/promises";
import { isErrorCode, readUtf8 } from "./atomic-file";

export class FileTargetUnavailableError extends Error {
  constructor() {
    super("The selected file's symbolic-link target is unavailable.");
  }
}

export async function readVersionedFile(path: string) {
  let resolved: string;
  try {
    resolved = await realpath(path);
  } catch (error) {
    if (!isErrorCode(error, "ENOENT")) throw error;
    try {
      await lstat(path);
      throw new FileTargetUnavailableError();
    } catch (statError) {
      if (!isErrorCode(statError, "ENOENT")) throw statError;
      resolved = path;
    }
  }
  let contents: string | null;
  try {
    contents = await readUtf8(resolved);
  } catch (error) {
    if (!isErrorCode(error, "ENOENT")) throw error;
    contents = null;
  }
  const revision = createHash("sha256")
    .update(JSON.stringify([resolved, contents]))
    .digest("hex");
  return { resolved, contents, revision };
}
