import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { rejects } from "node:assert/strict";
import { chmod, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { reset } from "@logtape/logtape";
import { ProjectTrustStore, SessionManager } from "@earendil-works/pi-coding-agent";
import {
  allowFixtureOrigin,
  cleanupFixtures,
  fixture as piFixture,
  guardFixtureNetwork,
  loadFaux,
} from "../pi/test-fixture";
import * as piSession from "../pi/sessions/session";
import { startBackendRuntime } from "../runtime/startup";
import { loadSettings } from "../settings/settings";
import * as atomicFile from "../storage/atomic-file";
import { testTempRoot } from "../test-support/temp";
import { payloadDirectory } from "../test-support/logging";
import { waitFor } from "../test-support/wait";
import { startBackendLogging } from "./logging";

const fixtures: string[] = [];

async function fixture() {
  const directory = await mkdtemp(join(testTempRoot(), "goldfinch-logging-test-"));
  fixtures.push(directory);
  return directory;
}

afterEach(async () => {
  await cleanupFixtures();
  await reset();
  for (const directory of fixtures.splice(0)) {
    await rm(directory, { recursive: true });
  }
});

describe("backend diagnostics", () => {
  it.each([true, false])("records lifecycle events only when debug is %s", async (debug) => {
    guardFixtureNetwork();
    const root = await fixture();
    const dataRoot = join(root, "private-data-path");
    const settings = await loadSettings(dataRoot);
    await settings.save({ ...settings.settings, logging: { debug } });
    const runtime = await startBackendRuntime(
      {
        type: "start",
        dataRoot,
        runDirectory: root,
        runId: "test-run",
        soundsDirectory: join(root, "sounds"),
        appVersion: "0.1.0",
      },
      new AbortController().signal,
      () => {},
      async () => {},
    );
    await runtime.close();
    const log = await readFile(join(root, "backend.log"), "utf8");
    const records = log
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { level: string; message: string });
    const lifecycle = records
      .filter((record) => record.level === "DEBUG")
      .map((record) => record.message);
    expect(lifecycle).toEqual(
      debug
        ? ["Backend startup started", "Backend shutdown started", "Backend shutdown completed"]
        : [],
    );
    expect(log).not.toContain(dataRoot);
  });

  it("classifies backend failures without recording private error details", async () => {
    guardFixtureNetwork();
    const root = await fixture();
    const runtime = await startBackendRuntime(
      {
        type: "start",
        dataRoot: join(root, "private-data-path"),
        runDirectory: root,
        runId: "test-run",
        soundsDirectory: join(root, "sounds"),
        appVersion: "0.1.0",
      },
      new AbortController().signal,
      () => {},
      async () => {},
    );
    const failures = [
      new TypeError("private type detail"),
      new RangeError("private range detail"),
      new ReferenceError("private reference detail"),
      new Error("private unclassified detail"),
    ];
    const replace = spyOn(atomicFile, "replaceFile").mockImplementation(async () => {
      throw failures.shift();
    });
    try {
      allowFixtureOrigin(runtime.endpoint);
      for (let count = 0; count < 4; count++) {
        const response = await fetch(`${runtime.endpoint}/api/settings/debug`, {
          method: "POST",
          headers: { "content-type": "application/json", origin: runtime.endpoint },
          body: JSON.stringify({ debug: true }),
        });
        expect(response.status).toBe(500);
      }
    } finally {
      replace.mockRestore();
      await runtime.close();
    }
    const log = await readFile(join(root, "backend.log"), "utf8");
    const reasons = log
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { properties: { reason?: string } })
      .flatMap((record) => (record.properties.reason ? [record.properties.reason] : []));
    expect(reasons).toEqual(["type-error", "range-error", "reference-error", "operation-failed"]);
    expect(log).not.toContain("private");
    expect(log).not.toContain(root);
  });

  it("logs recoverable history requests without reporting a backend failure", async () => {
    guardFixtureNetwork();
    const root = await fixture();
    const reports: Error[] = [];
    const runtime = await startBackendRuntime(
      {
        type: "start",
        dataRoot: join(root, "data"),
        runDirectory: root,
        runId: "test-run",
        soundsDirectory: join(root, "sounds"),
        appVersion: "0.1.0",
      },
      new AbortController().signal,
      (error) => reports.push(error),
      async () => {},
    );
    try {
      allowFixtureOrigin(runtime.endpoint);
      const request = (path: string, body: unknown) =>
        fetch(`${runtime.endpoint}${path}`, {
          method: "POST",
          headers: { "content-type": "application/json", origin: runtime.endpoint },
          body: JSON.stringify(body),
        });
      const failure = await request("/api/conversation/history", { sessionId: "missing" });
      expect(failure.status).toBe(409);
      expect(await failure.json()).toMatchObject({ error: { code: "history-failed" } });
      expect((await request("/api/settings/debug", { debug: false })).status).toBe(200);
      expect(reports).toEqual([]);
    } finally {
      await runtime.close();
    }
    const log = await readFile(join(root, "backend.log"), "utf8");
    expect(log).toContain('"operation":"server-request"');
    expect(log).not.toContain("missing");
  });

  it("reports a failed visits request to its caller without leaving a backend warning", async () => {
    guardFixtureNetwork();
    const root = await fixture();
    const dataRoot = join(root, "data");
    const reports: Error[] = [];
    const runtime = await startBackendRuntime(
      {
        type: "start",
        dataRoot,
        runDirectory: root,
        runId: "test-run",
        soundsDirectory: join(root, "sounds"),
        appVersion: "0.1.0",
      },
      new AbortController().signal,
      (error) => reports.push(error),
      async () => {},
    );
    try {
      allowFixtureOrigin(runtime.endpoint);
      await writeFile(join(dataRoot, "session-visits.toml"), 'visits = "invalid"');
      const request = () =>
        fetch(`${runtime.endpoint}/api/conversation/visits`, {
          headers: { origin: runtime.endpoint },
        });
      const failed = await request();
      expect(failed.status).toBe(500);
      expect(await failed.json()).toMatchObject({
        error: { code: "session-visits-load-failed" },
      });
      await writeFile(join(dataRoot, "session-visits.toml"), "visits = []");
      expect((await request()).status).toBe(200);
      expect(reports).toEqual([]);
    } finally {
      await runtime.close();
    }
    expect(await readFile(join(root, "backend.log"), "utf8")).toContain(
      '"operation":"selection-load"',
    );
  });

  it("logs an initial no-model failure while running without sensitive Pi diagnostics", async () => {
    const root = await fixture();
    const { cwd, agentDir } = await piFixture(false);
    new ProjectTrustStore(agentDir).set(cwd, false);
    const settings = await loadSettings(join(root, "data"));
    await settings.save({ ...settings.settings, logging: { debug: true } });
    const runtime = await startBackendRuntime(
      {
        type: "start",
        dataRoot: join(root, "data"),
        runDirectory: root,
        runId: "test-run",
        soundsDirectory: join(root, "sounds"),
        appVersion: "0.1.0",
      },
      new AbortController().signal,
      () => {},
      async () => {},
    );
    try {
      allowFixtureOrigin(runtime.endpoint);
      const response = await fetch(`${runtime.endpoint}/api/conversation/open`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: runtime.endpoint },
        body: JSON.stringify({ cwd }),
      });
      expect(response.status).toBe(202);
      const path = join(root, "backend.log");
      const log = await waitFor(async () => {
        const text = await readFile(path, "utf8");
        return text.includes("no-model-available") && text;
      }, "the no-model failure in the backend log");
      expect(log).toContain('"operation":"conversation"');
      expect(log).toContain('"reason":"no-model-available"');
      expect(log).toContain("Session startup started");
      expect(log).toContain("Session startup failed");
      expect(log).not.toContain(agentDir);
      expect(log).not.toContain("No models available.");
    } finally {
      await runtime.close();
    }
  });

  it("makes a sparse log entry visible while the backend is running", async () => {
    const directory = await fixture();
    const logging = await startBackendLogging(directory, "run-id", false, () => {});
    try {
      logging.logger.info("backend ready");
      expect(await readFile(join(directory, "backend.log"), "utf8")).toContain("backend ready");
    } finally {
      await logging.close();
    }
  });

  it("writes to the selected run, changes debug level, and flushes on shutdown", async () => {
    const directory = await fixture();
    const errors: Error[] = [];
    const logging = await startBackendLogging(directory, "run-id", false, (error) =>
      errors.push(error),
    );
    logging.logger.debug("hidden debug");
    logging.logger.info("backend started");
    logging.setDebug(true);
    logging.logger.debug("enabled debug");
    logging.setDebug(false);
    logging.logger.debug("disabled again");
    await logging.close();
    expect(errors).toEqual([]);

    const records = (await readFile(join(directory, "backend.log"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(records).toHaveLength(2);
    expect(JSON.stringify(records)).not.toContain("hidden debug");
    expect(JSON.stringify(records)).not.toContain("disabled again");
    expect(JSON.stringify(records)).toContain("enabled debug");
    expect(JSON.stringify(records)).toContain("run-id");
    expect(records[0]).toMatchObject({
      "@timestamp": expect.any(String),
      level: "INFO",
      properties: { component: "backend", runId: "run-id" },
    });
  });

  it("writes payloads only after explicit opt-in and stops when debug is disabled", async () => {
    const directory = await fixture();
    const errors: Error[] = [];
    const logging = await startBackendLogging(directory, "run-id", true, (error) =>
      errors.push(error),
    );
    logging.logger.payload("event", { text: "before opt-in" });
    logging.setFullPayload(true);
    logging.logger.payload("event", { text: "opted-in content" });
    logging.setDebug(false);
    logging.logger.payload("event", { text: "after debug disabled" });
    logging.setDebug(true);
    logging.logger.payload("event", { text: "after debug restored" });
    await logging.close();
    expect(errors).toEqual([]);
    const payload = await readFile(join(await payloadDirectory(directory), "payload.log"), "utf8");
    expect(payload).toContain("opted-in content");
    expect(payload).not.toContain("before opt-in");
    expect(payload).not.toContain("after debug disabled");
    expect(payload).not.toContain("after debug restored");
    expect(await readFile(join(directory, "backend.log"), "utf8")).not.toContain(
      "opted-in content",
    );
  });

  it("uses the persisted opt-in for conversation events after startup", async () => {
    const root = await fixture();
    const { cwd, agentDir } = await piFixture();
    new ProjectTrustStore(agentDir).set(cwd, true);
    const session = SessionManager.create(cwd, join(root, "sessions"));
    session.appendMessage({ role: "user", content: "Initial message", timestamp: 1 });
    const settings = await loadSettings(join(root, "data"));
    await settings.save({ ...settings.settings, logging: { debug: true, fullPayload: true } });
    const { fauxProvider, fauxAssistantMessage } = await loadFaux();
    const provider = fauxProvider({ tokensPerSecond: 100, tokenSize: { min: 1, max: 1 } });
    provider.setResponses([fauxAssistantMessage("persisted logging response")]);
    const original = piSession.startPiSession;
    const start = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
      const result = await original(options);
      if (result) result.session.agent.streamFunction = provider.provider.streamSimple;
      return result;
    });
    const runtime = await startBackendRuntime(
      {
        type: "start",
        dataRoot: join(root, "data"),
        runDirectory: root,
        runId: "test-run",
        soundsDirectory: join(root, "sounds"),
        appVersion: "0.1.0",
      },
      new AbortController().signal,
      () => {},
      async () => {},
    );
    try {
      allowFixtureOrigin(runtime.endpoint);
      const post = (path: string, value: unknown) =>
        fetch(`${runtime.endpoint}${path}`, {
          method: "POST",
          headers: { "content-type": "application/json", origin: runtime.endpoint },
          body: JSON.stringify(value),
        });
      expect(
        (await post("/api/conversation/open", { cwd, sessionFile: session.getSessionFile() }))
          .status,
      ).toBe(202);
      await waitFor(async () => start.mock.calls.length > 0, "the conversation to start");
      await waitFor(async () => {
        const response = await post("/api/conversation/prompt", {
          sessionId: session.getSessionId(),
          text: "persisted logging prompt",
        });
        return response.status === 202;
      }, "the conversation to accept a prompt");
      const contents = await waitFor(async () => {
        const text = await readFile(join(await payloadDirectory(root), "payload.log"), "utf8");
        return text.includes("persisted logging prompt") && text;
      }, "persisted logging to record a conversation event");
      expect(contents).toContain("persisted logging prompt");
    } finally {
      start.mockRestore();
      await runtime.close();
    }
  }, 30_000);

  it("reports payload serialization failures without recording their content", async () => {
    const directory = await fixture();
    const errors: Error[] = [];
    const logging = await startBackendLogging(directory, "run-id", true, (error) =>
      errors.push(error),
    );
    const circular: { privateValue: string; self?: unknown } = { privateValue: "private" };
    circular.self = circular;
    logging.setFullPayload(true);
    logging.logger.payload("event", circular);
    await logging.close();
    expect(errors).toHaveLength(1);
    expect(errors[0]?.message).toContain("serialize");
    expect(
      await readFile(join(await payloadDirectory(directory), "payload.log"), "utf8"),
    ).not.toContain("private");
  });

  it("chunks large payloads and bounds retained payload files", async () => {
    const directory = await fixture();
    const errors: Error[] = [];
    const logging = await startBackendLogging(directory, "run-id", true, (error) =>
      errors.push(error),
    );
    logging.setFullPayload(true);
    const value = "x".repeat(4 * 1024 * 1024);
    for (let index = 0; index < 5; index++) logging.logger.payload("event", { index, value });
    await logging.close();
    expect(errors).toEqual([]);
    const payloadRoot = await payloadDirectory(directory);
    const files = (await readdir(payloadRoot)).filter((name) => name.startsWith("payload.log"));
    expect(files.length).toBeGreaterThan(1);
    expect(files.length).toBeLessThanOrEqual(4);
    for (const file of files) {
      expect(
        (await Bun.file(join(payloadRoot, file)).arrayBuffer()).byteLength,
      ).toBeLessThanOrEqual(8 * 1024 * 1024);
    }
    const records = (await readFile(join(payloadRoot, "payload.log"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(records.some((record) => record.properties.encoding === "base64")).toBe(true);
  }, 30_000);

  it("reconstructs a large payload from its ordered chunks", async () => {
    const directory = await fixture();
    const errors: Error[] = [];
    const logging = await startBackendLogging(directory, "run-id", true, (error) =>
      errors.push(error),
    );
    logging.setFullPayload(true);
    const text = "🐦".repeat(1024 * 1024 + 1);
    logging.logger.payload("event", { text });
    await logging.close();
    expect(errors).toEqual([]);
    const chunks = (await readFile(join(await payloadDirectory(directory), "payload.log"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line).properties);
    expect(chunks.map((chunk) => chunk.index)).toEqual([0, 1]);
    expect(chunks.every((chunk) => chunk.total === 2 && chunk.encoding === "base64")).toBe(true);
    const decoded = Buffer.concat(chunks.map((chunk) => Buffer.from(chunk.data, "base64")));
    expect(JSON.parse(decoded.toString("utf8"))).toEqual({
      message: "event",
      properties: { text },
    });
  }, 30_000);

  it("rotates the real file within its configured backup count", async () => {
    const directory = await fixture();
    const errors: Error[] = [];
    const logging = await startBackendLogging(directory, "run-id", false, (error) =>
      errors.push(error),
    );
    const message = "x".repeat(900_000);
    for (let index = 0; index < 8; index++) {
      logging.logger.info("entry {index}: {message}", { index, message });
    }
    await logging.close();
    expect(errors).toEqual([]);

    const files = (await readdir(directory)).filter((name) => name.startsWith("backend.log"));
    expect(files.length).toBeGreaterThan(1);
    expect(files.length).toBeLessThanOrEqual(2);
    for (const file of files) {
      const bytes = await Bun.file(join(directory, file)).arrayBuffer();
      expect(bytes.byteLength).toBeLessThanOrEqual(3 * 1024 * 1024);
    }
  }, 30_000);

  it("keeps oversized log entries within the file size limit", async () => {
    const directory = await fixture();
    const errors: Error[] = [];
    const logging = await startBackendLogging(directory, "run-id", false, (error) =>
      errors.push(error),
    );
    logging.logger.info("{message}", { message: "y".repeat(1024 * 1024) });
    logging.logger.error("{message}", { message: '\\"\u0001\u{1f426}'.repeat(1024 * 1024) });
    await logging.close();
    expect(errors).toEqual([]);

    const files = (await readdir(directory)).filter((name) => name.startsWith("backend.log"));
    expect(files).toHaveLength(2);
    for (const file of files) {
      expect((await Bun.file(join(directory, file)).arrayBuffer()).byteLength).toBeLessThanOrEqual(
        3 * 1024 * 1024,
      );
    }
    const record = JSON.parse(await readFile(join(directory, "backend.log"), "utf8"));
    expect(record.message).toBe("Oversized log entry truncated");
    expect(record.properties).toMatchObject({ component: "backend", runId: "run-id" });
    expect(record.properties.excerpt).toContain("message");
    const previous = JSON.parse(await readFile(join(directory, "backend.log.1"), "utf8"));
    expect(previous.properties.message).toBe("y".repeat(1024 * 1024));
  });

  it("reports an unavailable log directory", async () => {
    const directory = await fixture();
    await rejects(startBackendLogging(join(directory, "missing"), "run-id", false, () => {}));
  });

  it.skipIf(process.platform !== "win32")("reports a backup rotation failure", async () => {
    const directory = await fixture();
    const errors: Error[] = [];
    const logging = await startBackendLogging(directory, "run-id", false, (error) =>
      errors.push(error),
    );
    const first = join(directory, "backend.log.1");
    await writeFile(first, "previous log");
    await chmod(first, 0o444);
    try {
      const message = `do-not-report-record${"x".repeat(900_000)}`;
      logging.logger.info("{message}", { message });
      logging.logger.info("{message}", { message });
    } finally {
      await chmod(first, 0o666);
    }

    await rejects(logging.close());
    expect(errors.length).toBeGreaterThan(0);
    expect(errors[0]?.message).toContain("Backend logging");
    expect(errors[0]?.message).not.toContain("do-not-report-record");
    expect(await readFile(first, "utf8")).toBe("previous log");
  });
});
