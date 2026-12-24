import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { startBackendRuntime } from "./startup";
import type { parseStandaloneOptions } from "./standalone-config";

export async function startStandalone(
  options: Awaited<ReturnType<typeof parseStandaloneOptions>>,
  appVersion: string,
  signal: AbortSignal,
  reportError: (error: Error) => void,
) {
  signal.throwIfAborted();
  if (!isAbsolute(options.dataRoot)) throw new Error("The data directory must be absolute.");
  const runId = randomUUID();
  const runDirectory = join(options.dataRoot, "logs", runId);
  await mkdir(runDirectory, { recursive: true });
  const runtime = await startBackendRuntime(
    {
      type: "start",
      dataRoot: options.dataRoot,
      runDirectory,
      runId,
      soundsDirectory: options.soundsDirectory,
      appVersion,
    },
    signal,
    reportError,
    undefined,
    undefined,
    options,
  );
  return { ...runtime, runDirectory };
}
