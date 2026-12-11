import { Buffer } from "node:buffer";
import { join } from "node:path";
import { getRotatingFileSink } from "@logtape/file";
import {
  configure,
  dispose,
  getLogger,
  jsonLinesFormatter,
  type LogRecord,
  withFilter,
} from "@logtape/logtape";

const maxFileSize = 3 * 1024 * 1024;
const maxEntrySize = maxFileSize - 1024;

export type BackendLogger = ReturnType<typeof getLogger>;

export async function startBackendLogging(
  runDirectory: string,
  runId: string,
  initialDebug: boolean,
  reportError: (error: Error) => void,
) {
  let debug = initialDebug;
  let loggingFailure: Error | undefined;
  const file = getRotatingFileSink(join(runDirectory, "backend.log"), {
    formatter(record: LogRecord) {
      const formatted = jsonLinesFormatter(record);
      if (Buffer.byteLength(formatted, "utf8") <= maxEntrySize) return formatted;

      // Reserve space for JSON escaping.
      const excerpt = Buffer.from(formatted)
        .subarray(0, Math.floor((maxEntrySize - 1024) / 2))
        .toString("utf8");
      return jsonLinesFormatter({
        category: ["goldfinch", "backend"],
        level: record.level,
        timestamp: record.timestamp,
        message: ["Oversized log entry truncated"],
        rawMessage: "Oversized log entry truncated",
        properties: { component: "backend", runId: runId.slice(0, 64), excerpt },
      });
    },
    maxSize: maxFileSize,
    bufferSize: 0,
    maxFiles: 1,
  });
  try {
    await configure({
      sinks: {
        file: withFilter(file, (record) => debug || record.level !== "debug"),
        errors: (record: LogRecord) => {
          const error = new Error(`Backend logging failure: ${String(record.properties.error)}`, {
            cause: record.properties.error,
          });
          loggingFailure ??= error;
          reportError(error);
        },
      },
      loggers: [
        { category: ["goldfinch", "backend"], lowestLevel: "debug", sinks: ["file"] },
        { category: ["logtape", "meta"], lowestLevel: "error", sinks: ["errors"] },
      ],
    });
  } catch (error) {
    try {
      file[Symbol.dispose]();
    } catch (closeError) {
      throw new AggregateError([error, closeError], "Cannot configure or close backend logging");
    }
    throw error;
  }

  return {
    logger: getLogger(["goldfinch", "backend"]).with({ component: "backend", runId }),
    setDebug(enabled: boolean) {
      debug = enabled;
    },
    async close() {
      await dispose();
      if (loggingFailure) throw loggingFailure;
    },
  };
}
