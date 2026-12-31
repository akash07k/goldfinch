import { mkdir, open, readdir, rename, rm, rmdir } from "node:fs/promises";
import { join } from "node:path";
import { isErrorCode } from "../../storage/atomic-file";

const uploadIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

export class UploadStorageError extends Error {}

export function validUpload(id: string, name: string) {
  return uploadIdPattern.test(id) && name.length > 0 && !name.includes("\0");
}

function storedName(name: string) {
  let safe = "";
  for (const character of name) {
    const next = character.charCodeAt(0) < 32 || '<>:"/\\|?*'.includes(character) ? "_" : character;
    if (Buffer.byteLength(safe + next, "utf8") > 200) break;
    safe += next;
  }
  return `file-${safe.replace(/[. ]+$/u, "") || "attachment"}`;
}

export function createUploads(dataRoot: string) {
  const root = join(dataRoot, "uploads");
  const writing = new Map<string, Promise<string>>();

  async function removeEmpty(directory: string) {
    try {
      await rmdir(directory);
    } catch (error) {
      if (!isErrorCode(error, "ENOENT") && !isErrorCode(error, "ENOTEMPTY")) throw error;
    }
  }

  async function initialize() {
    try {
      await mkdir(root, { recursive: true, mode: 0o700 });
      for (const entry of await readdir(root, { withFileTypes: true })) {
        if (!entry.isDirectory() || !uploadIdPattern.test(entry.name)) continue;
        const directory = join(root, entry.name);
        await rm(join(directory, ".partial"), { force: true });
        await removeEmpty(directory);
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new UploadStorageError(`Cannot prepare upload storage: ${detail}`, { cause: error });
    }
  }

  async function write(id: string, name: string, body: ReadableStream<Uint8Array> | null) {
    if (!validUpload(id, name)) throw new Error("Invalid upload identifier or file name.");
    if (writing.has(id)) throw new Error("An upload with this identifier is already in progress.");
    const operation = (async () => {
      const directory = join(root, id);
      const partial = join(directory, ".partial");
      const destination = join(directory, storedName(name));
      await mkdir(directory, { mode: 0o700 });
      try {
        const file = await open(partial, "wx", 0o600);
        try {
          if (body) {
            const reader = body.getReader();
            try {
              while (true) {
                const chunk = await reader.read();
                if (chunk.done) break;
                let offset = 0;
                while (offset < chunk.value.byteLength) {
                  const { bytesWritten } = await file.write(
                    chunk.value,
                    offset,
                    chunk.value.byteLength - offset,
                  );
                  if (!bytesWritten) throw new Error("The upload could not be written.");
                  offset += bytesWritten;
                }
              }
            } finally {
              reader.releaseLock();
            }
          }
        } finally {
          await file.close();
        }
        await rename(partial, destination);
        return destination;
      } catch (error) {
        try {
          await rm(partial, { force: true });
          await removeEmpty(directory);
        } catch (cleanup) {
          const detail = error instanceof Error ? error.message : String(error);
          const cleanupDetail = cleanup instanceof Error ? cleanup.message : String(cleanup);
          throw new Error(`Upload failed: ${detail}; cleanup failed: ${cleanupDetail}`, {
            cause: error,
          });
        }
        throw error;
      }
    })();
    writing.set(id, operation);
    try {
      return await operation;
    } finally {
      writing.delete(id);
    }
  }

  async function discard(id: string, name: string) {
    if (!validUpload(id, name)) throw new Error("Invalid upload identifier or file name.");
    const pending = writing.get(id);
    if (pending) await Promise.allSettled([pending]);
    const directory = join(root, id);
    await rm(join(directory, storedName(name)), { force: true });
    await rm(join(directory, ".partial"), { force: true });
    await removeEmpty(directory);
  }

  return { initialize, write, discard };
}
