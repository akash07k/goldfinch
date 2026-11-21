import { watch, type FSWatcher } from "node:fs";
import { stat } from "node:fs/promises";
import { dirname } from "node:path";
import { type discoverSessions } from "./discovery";
import { pathKey } from "../manager";

type Snapshot = Awaited<ReturnType<typeof discoverSessions>>;

export function watchSessionDiscovery(
  load: () => Promise<Snapshot>,
  publish: (snapshot: Snapshot) => void,
  reportError: (error: Error) => void,
  fallbackMs = 30_000,
) {
  const watchers = new Map<string, FSWatcher>();
  const watchFailures = new Map<string, string>();
  let closed = false;
  let requested = false;
  let running: Promise<void> | undefined;
  let debounce: ReturnType<typeof setTimeout> | undefined;
  let fallback: ReturnType<typeof setTimeout> | undefined;

  function schedule() {
    if (closed || debounce) return;
    debounce = setTimeout(() => {
      debounce = undefined;
      void refresh();
    }, 200);
  }

  async function existingParent(path: string): Promise<string | undefined> {
    let current = path;
    while (true) {
      try {
        if ((await stat(current)).isDirectory()) return current;
      } catch {
        // A missing root can be created later; watch its nearest existing parent.
      }
      const parent = dirname(current);
      if (parent === current) return undefined;
      current = parent;
    }
  }

  async function updateWatchers(roots: string[]) {
    const wanted = new Map<string, string>();
    for (const root of roots) {
      const directory = await existingParent(root);
      if (directory) wanted.set(pathKey(directory), directory);
    }
    if (closed) return;
    for (const [key, watcher] of watchers) {
      if (!wanted.has(key)) {
        watcher.close();
        watchers.delete(key);
      }
    }
    for (const key of watchFailures.keys()) {
      if (!wanted.has(key)) watchFailures.delete(key);
    }
    for (const [key, directory] of wanted) {
      if (watchers.has(key) || watchFailures.has(key)) continue;
      try {
        const watcher = watch(directory, { persistent: false }, (_event, name) => {
          if (name && name.toString().toLowerCase().endsWith(".lock")) return;
          schedule();
        });
        watchers.set(key, watcher);
        watchFailures.delete(key);
        watcher.on("error", () => {
          if (watchers.get(key) !== watcher) return;
          watcher.close();
          watchers.delete(key);
          watchFailures.set(key, directory);
          schedule();
        });
      } catch {
        watchFailures.set(key, directory);
      }
    }
  }

  function refresh(): Promise<void> {
    if (closed) return Promise.resolve();
    requested = true;
    if (running) return running;
    running = (async () => {
      while (requested && !closed) {
        requested = false;
        const snapshot = await load();
        await updateWatchers(snapshot.roots);
        if (closed) return;
        publish({
          ...snapshot,
          errors: [
            ...snapshot.errors,
            ...[...watchFailures.values()].map((path) => ({
              path,
              kind: "storage-root" as const,
              message: "Cannot watch session storage; periodic refresh remains active.",
            })),
          ],
        });
      }
    })()
      .catch((error: unknown) => {
        reportError(error instanceof Error ? error : new Error(String(error)));
      })
      .finally(() => {
        running = undefined;
      });
    return running;
  }

  function scheduleFallback() {
    fallback = setTimeout(async () => {
      watchFailures.clear();
      await refresh();
      if (!closed) scheduleFallback();
    }, fallbackMs);
  }

  scheduleFallback();
  void refresh();
  return {
    refresh,
    async close() {
      closed = true;
      if (debounce) clearTimeout(debounce);
      if (fallback) clearTimeout(fallback);
      for (const watcher of watchers.values()) watcher.close();
      watchers.clear();
      await running;
    },
  };
}
