import { randomUUID } from "node:crypto";
import { open, readFile, rename, unlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

export function isErrorCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

export function fileOperationError(message: string, error: unknown): Error {
  return new Error(`${message}: ${String(error)}`, { cause: error });
}

export async function readUtf8(path: string): Promise<string> {
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(await readFile(path));
}

export async function removeIfPresent(path: string): Promise<void> {
  try {
    await unlink(path);
  } catch (error) {
    if (!isErrorCode(error, "ENOENT")) throw error;
  }
}

export async function replaceFile(
  path: string,
  contents: string,
  options?: { sync?: boolean; beforeReplace?: () => Promise<void> },
): Promise<void> {
  const temporary = join(dirname(path), `.${basename(path)}-${randomUUID()}.tmp`);
  const file = await open(temporary, "wx");
  try {
    try {
      await file.writeFile(contents);
      if (options?.sync) await file.sync();
    } catch (error) {
      try {
        await file.close();
      } catch (closeError) {
        throw new AggregateError(
          [error, closeError],
          `Cannot write temporary file: ${String(error)}; cannot close it: ${String(closeError)}`,
        );
      }
      throw error;
    }
    await file.close();
    if (options?.beforeReplace) await options.beforeReplace();
    await rename(temporary, path);
  } catch (error) {
    try {
      await unlink(temporary);
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        `Cannot replace file: ${String(error)}; cannot remove temporary file ${temporary}: ${String(cleanupError)}`,
      );
    }
    throw error;
  }
}
