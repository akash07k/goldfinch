import { lstat, mkdir, unlink } from "node:fs/promises";
import { dirname } from "node:path";
import { replaceFile } from "../../storage/atomic-file";
import { readVersionedFile } from "../../storage/versioned-file";

export class SystemPromptChangedError extends Error {
  constructor() {
    super("The prompt file changed outside Goldfinch. Your draft has not been saved.");
  }
}

export class SystemPromptBusyError extends Error {
  constructor() {
    super("Another prompt file change is in progress. Try again when it finishes.");
  }
}

export function createSystemPromptFiles() {
  let busy = false;

  async function edit<T>(operation: () => Promise<T>): Promise<T> {
    if (busy) throw new SystemPromptBusyError();
    busy = true;
    try {
      return await operation();
    } finally {
      busy = false;
    }
  }

  async function current(path: string, revision: string) {
    const snapshot = await readVersionedFile(path);
    if (snapshot.revision !== revision) throw new SystemPromptChangedError();
    return snapshot;
  }

  return {
    async load(path: string) {
      const snapshot = await readVersionedFile(path);
      const linked = snapshot.contents !== null && (await lstat(path)).isSymbolicLink();
      return { revision: snapshot.revision, content: snapshot.contents, linked };
    },
    async save(path: string, revision: string, content: string) {
      return edit(async () => {
        const snapshot = await current(path, revision);
        await mkdir(dirname(snapshot.resolved), { recursive: true });
        await current(path, revision);
        await replaceFile(snapshot.resolved, content);
      });
    },
    async remove(path: string, revision: string) {
      return edit(async () => {
        const snapshot = await current(path, revision);
        if (snapshot.contents === null) throw new Error("The prompt file does not exist.");
        await unlink(path);
      });
    },
  };
}
