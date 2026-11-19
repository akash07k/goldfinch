import { mkdir, open, rm } from "node:fs/promises";
import { dirname } from "node:path";

export async function acquireBuildLock(path: string): Promise<() => Promise<void>> {
  await mkdir(dirname(path), { recursive: true });
  let file;
  try {
    file = await open(path, "wx");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "EEXIST") {
      throw new Error(
        `A Goldfinch package build is already running or left a stale lock: ${path}. ` +
          "If no build is running, remove the lock and retry.",
        { cause: error },
      );
    }
    throw error;
  }
  await file.close();
  return async () => rm(path);
}
