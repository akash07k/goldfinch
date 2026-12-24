import { stat } from "node:fs/promises";

/** Stats a project folder, replacing the raw system error for a missing path. */
export async function statProjectFolder(cwd: string, missing: (message: string) => Error) {
  return stat(cwd).catch((error: NodeJS.ErrnoException) => {
    throw error.code === "ENOENT" ? missing("The project folder does not exist.") : error;
  });
}
