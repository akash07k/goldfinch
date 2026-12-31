import { Buffer } from "node:buffer";
import { mkdtemp } from "node:fs/promises";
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
const maxPayloadFileSize = 8 * 1024 * 1024;
const maxPayloadChunkBytes = 4 * 1024 * 1024;

type LogProperties = Record<string, unknown>;
export type BackendLogger = {
  debug(message: string, properties?: LogProperties): void;
  info(message: string, properties?: LogProperties): void;
  error(message: string, properties?: LogProperties): void;
  payload(message: string, properties?: LogProperties): void;
};

export async function startBackendLogging(
  runDirectory: string,
  runId: string,
  initialDebug: boolean,
  reportError: (error: Error) => void,
) {
  let debug = initialDebug;
  let fullPayload = false;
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
  let payloadFile: typeof file;
  try {
    const payloadDirectory =
      process.platform === "linux" ? await mkdtemp(join(runDirectory, "payload-")) : runDirectory;
    payloadFile = getRotatingFileSink(join(payloadDirectory, "payload.log"), {
      formatter: jsonLinesFormatter,
      maxSize: maxPayloadFileSize,
      bufferSize: 0,
      maxFiles: 3,
    });
  } catch (error) {
    try {
      file[Symbol.dispose]();
    } catch (closeError) {
      throw new AggregateError([error, closeError], "Cannot initialize or close backend logging");
    }
    throw error;
  }
  try {
    await configure({
      sinks: {
        file: withFilter(file, (record) => debug || record.level !== "debug"),
        payload: withFilter(payloadFile, () => debug && fullPayload),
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
        { category: ["goldfinch", "payload"], lowestLevel: "debug", sinks: ["payload"] },
        { category: ["logtape", "meta"], lowestLevel: "error", sinks: ["errors"] },
      ],
    });
  } catch (error) {
    const errors: unknown[] = [error];
    for (const sink of [file, payloadFile]) {
      try {
        sink[Symbol.dispose]();
      } catch (closeError) {
        errors.push(closeError);
      }
    }
    if (errors.length > 1)
      throw new AggregateError(errors, "Cannot configure or close backend logging");
    throw error;
  }

  const raw = getLogger(["goldfinch", "backend"]).with({ component: "backend", runId });
  const payloadRaw = getLogger(["goldfinch", "payload"]).with({ component: "payload", runId });
  const logger: BackendLogger = {
    debug: (message, properties) => raw.debug(message, properties),
    info: (message, properties) => raw.info(message, properties),
    error: (message, properties) => raw.error(message, properties),
    payload: (message, properties) => {
      if (!debug || !fullPayload) return;
      let encoded: Buffer;
      try {
        encoded = Buffer.from(JSON.stringify({ message, properties }), "utf8");
      } catch (error) {
        reportError(
          new Error("Cannot serialize a conversation payload for logging.", { cause: error }),
        );
        return;
      }
      if (encoded.byteLength <= maxPayloadChunkBytes) {
        payloadRaw.debug(message, properties);
        return;
      }
      const total = Math.ceil(encoded.byteLength / maxPayloadChunkBytes);
      for (let index = 0; index < total; index++) {
        const start = index * maxPayloadChunkBytes;
        payloadRaw.debug("Full payload chunk", {
          encoding: "base64",
          index,
          total,
          data: encoded.subarray(start, start + maxPayloadChunkBytes).toString("base64"),
        });
      }
    },
  };
  return {
    logger,
    setDebug(enabled: boolean) {
      debug = enabled;
      if (!enabled) fullPayload = false;
    },
    setFullPayload(enabled: boolean) {
      fullPayload = debug && enabled;
    },
    async close() {
      await dispose();
      if (loggingFailure) throw loggingFailure;
    },
  };
}
