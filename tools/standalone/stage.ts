import { cp, lstat, mkdir, readdir, rename } from "node:fs/promises";
import { join } from "node:path";

async function existing(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    throw error;
  }
}

export async function publishStandalone(stage: string, destination: string, executable: string) {
  const entries = (await readdir(stage)).filter((name) => name !== executable);
  if (entries.includes("data") || entries.includes("config.toml"))
    throw new Error("The generated package cannot contain backend data or configuration.");
  await mkdir(destination, { recursive: true });
  const target = join(destination, executable);
  const previous = await existing(target);
  if (previous && !previous.isFile())
    throw new Error(`The standalone executable is not a regular file: ${target}`);
  if (!previous) {
    for (const entry of entries) {
      const path = join(destination, entry);
      if (await existing(path))
        throw new Error(`Cannot replace an existing file without a standalone backend: ${path}`);
    }
  }
  try {
    await rename(join(stage, executable), target);
  } catch (error) {
    throw new Error(`Cannot replace the standalone executable ${target}: ${String(error)}`, {
      cause: error,
    });
  }
  try {
    for (const entry of entries)
      await cp(join(stage, entry), join(destination, entry), { recursive: true, force: true });
  } catch (error) {
    throw new Error(
      `Cannot finish the standalone package at ${destination}; generated files may be incomplete: ${String(error)}`,
      { cause: error },
    );
  }
}
