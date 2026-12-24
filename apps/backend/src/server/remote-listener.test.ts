import { afterEach, expect, it, spyOn } from "bun:test";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createConnection } from "node:net";
import { join } from "node:path";
import { defaultSettings, type DebugActionResult } from "contracts";
import { type AgentSession, ProjectTrustStore } from "@earendil-works/pi-coding-agent";
import * as piSession from "../pi/sessions/session";
import { allowFixtureOrigin, cleanupFixtures, fixture, loadFaux } from "../pi/test-fixture";
import { eventReader } from "../test-support/streams";
import { testTempRoot } from "../test-support/temp";
import { waitFor, waitLimitMs } from "../test-support/wait";
import { startFoundationListener } from "./listener";

const fixtures: string[] = [];
const unused = async () => {
  throw new Error("Unexpected settings action");
};

function listen(
  root: string,
  frontend: string,
  updateDebug: (debug: boolean) => Promise<DebugActionResult> = unused,
  browserOrigins: string[] = [],
  reportError: (error: Error) => void = (error) => {
    throw error;
  },
) {
  return startFoundationListener(
    join(root, "sounds"),
    () => ({ type: "foundation-state", appVersion: "1", settings: defaultSettings }),
    reportError,
    updateDebug,
    join(root, "data"),
    unused,
    unused,
    unused,
    unused,
    undefined,
    undefined,
    undefined,
    { hostname: "127.0.0.1", port: 0, frontend, browserOrigins },
  );
}

afterEach(async () => {
  await cleanupFixtures();
  for (const root of fixtures.splice(0)) await rm(root, { recursive: true, force: true });
});

it("allows only configured browser origins over HTTP", async () => {
  await fixture(false);
  const root = await mkdtemp(join(testTempRoot(), "goldfinch-browser-origin-"));
  fixtures.push(root);
  const frontend = join(root, "frontend");
  await mkdir(frontend);
  await writeFile(join(frontend, "index.html"), "frontend");
  const origin = "https://frontend.example";
  const listener = await listen(root, frontend, unused, [origin]);
  try {
    allowFixtureOrigin(listener.endpoint);
    const url = `${listener.endpoint}/api/controller`;
    const preflight = await fetch(url, { method: "OPTIONS", headers: { origin } });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe(origin);
    const claim = await fetch(url, { method: "POST", headers: { origin } });
    expect(claim.status).toBe(200);
    expect(claim.headers.get("access-control-allow-credentials")).toBe("true");
    const { id } = (await claim.json()) as { id: string };
    const events = await fetch(`${listener.endpoint}/api/events?controller=${id}`, {
      headers: { origin },
    });
    expect(events.status).toBe(200);
    expect(events.headers.get("access-control-allow-origin")).toBe(origin);
    const reader = events.body!.getReader();
    expect(await eventReader(reader)()).toContain(
      `"pathStyle":"${process.platform === "win32" ? "windows" : "posix"}"`,
    );
    await reader.cancel();
    expect(
      (await fetch(url, { method: "POST", headers: { origin: "https://other.example" } })).status,
    ).toBe(403);
  } finally {
    await listener.close();
  }
});

it("accepts uploads only from the active controller and cleans an unsent file", async () => {
  await fixture(false);
  const root = await mkdtemp(join(testTempRoot(), "goldfinch-remote-upload-"));
  fixtures.push(root);
  const frontend = join(root, "frontend");
  await mkdir(frontend);
  await writeFile(join(frontend, "index.html"), "frontend");
  const listener = await listen(root, frontend);
  try {
    allowFixtureOrigin(listener.endpoint);
    const request = (path: string, init?: RequestInit) =>
      fetch(`${listener.endpoint}${path}`, init);
    const claim = await request("/api/controller", { method: "POST" });
    const { id } = (await claim.json()) as { id: string };
    const uploadId = "a0000000-0000-4000-8000-000000000001";
    const path = `/api/uploads?id=${uploadId}&name=notes.txt`;
    expect((await request(path, { method: "POST", body: "wrong controller" })).status).toBe(409);
    const uploaded = await request(path, {
      method: "POST",
      headers: { "content-type": "application/octet-stream", "x-goldfinch-controller": id },
      body: "fixture data",
    });
    expect(uploaded.status).toBe(200);
    const result = (await uploaded.json()) as { path: string };
    expect(await readFile(result.path, "utf8")).toBe("fixture data");
    const discarded = await request("/api/uploads/discard", {
      method: "POST",
      headers: { "content-type": "application/json", "x-goldfinch-controller": id },
      body: JSON.stringify({ id: uploadId, name: "notes.txt" }),
    });
    expect(discarded.status).toBe(200);
    expect(await Bun.file(result.path).exists()).toBe(false);
  } finally {
    await listener.close();
  }
});

it("removes a partial upload after the client disconnects mid-stream", async () => {
  await fixture(false);
  const root = await mkdtemp(join(testTempRoot(), "goldfinch-interrupted-upload-"));
  fixtures.push(root);
  const frontend = join(root, "frontend");
  await mkdir(frontend);
  await writeFile(join(frontend, "index.html"), "frontend");
  const errors: Error[] = [];
  const listener = await listen(root, frontend, unused, [], (error) => errors.push(error));
  let socket: ReturnType<typeof createConnection> | undefined;
  try {
    allowFixtureOrigin(listener.endpoint);
    const claim = await fetch(`${listener.endpoint}/api/controller`, { method: "POST" });
    const { id } = (await claim.json()) as { id: string };
    const uploadId = "a0000000-0000-4000-8000-000000000004";
    const address = new URL(listener.endpoint);
    socket = createConnection({ host: "127.0.0.1", port: Number(address.port) });
    await once(socket, "connect");
    socket.write(
      `POST /api/uploads?id=${uploadId}&name=interrupted.txt HTTP/1.1\r\nHost: ${address.host}\r\nx-goldfinch-controller: ${id}\r\nContent-Type: application/octet-stream\r\nContent-Length: 100000\r\n\r\npartial`,
    );
    const partial = join(root, "data", "uploads", uploadId, ".partial");
    await waitFor(() => Bun.file(partial).exists(), "the upload to begin streaming");
    socket.destroy();
    await waitFor(
      async () => !(await Bun.file(partial).exists()) && errors.length > 0,
      "the interrupted upload to be cleaned",
    );
    expect(await Bun.file(partial).exists()).toBe(false);
  } finally {
    socket?.destroy();
    await listener.close();
  }
});

it("closes despite an upload that never finishes", async () => {
  await fixture(false);
  const root = await mkdtemp(join(testTempRoot(), "goldfinch-stalled-upload-"));
  fixtures.push(root);
  const frontend = join(root, "frontend");
  await mkdir(frontend);
  await writeFile(join(frontend, "index.html"), "frontend");
  const listener = await listen(root, frontend, unused, [], () => {});
  allowFixtureOrigin(listener.endpoint);
  const claim = await fetch(`${listener.endpoint}/api/controller`, { method: "POST" });
  const { id } = (await claim.json()) as { id: string };
  const uploadId = "a0000000-0000-4000-8000-000000000005";
  const address = new URL(listener.endpoint);
  const socket = createConnection({ host: "127.0.0.1", port: Number(address.port) });
  socket.on("error", () => {});
  try {
    await once(socket, "connect");
    socket.write(
      `POST /api/uploads?id=${uploadId}&name=stalled.txt HTTP/1.1\r\nHost: ${address.host}\r\nx-goldfinch-controller: ${id}\r\nContent-Type: application/octet-stream\r\nContent-Length: 100000\r\n\r\npartial`,
    );
    const partial = join(root, "data", "uploads", uploadId, ".partial");
    await waitFor(() => Bun.file(partial).exists(), "the upload to begin streaming");
    await listener.close();
    expect(await Bun.file(partial).exists()).toBe(false);
  } finally {
    socket.destroy();
  }
});

it("serves the browser bundle only in standalone mode without exposing adjacent files", async () => {
  await fixture(false);
  const root = await mkdtemp(join(testTempRoot(), "goldfinch-remote-listener-"));
  fixtures.push(root);
  const frontend = join(root, "frontend");
  await mkdir(join(frontend, "api"), { recursive: true });
  await mkdir(join(frontend, "assets"));
  await writeFile(join(frontend, "index.html"), "<h1>Remote Goldfinch</h1>");
  await writeFile(join(frontend, "assets", "app.js"), "console.log('frontend');");
  await writeFile(join(frontend, "api", "unknown"), "not an API response");
  await writeFile(join(root, "secret.txt"), "not frontend");
  const listener = await listen(root, frontend);
  try {
    allowFixtureOrigin(listener.endpoint);
    expect(await (await fetch(listener.endpoint)).text()).toContain("Remote Goldfinch");
    const asset = await fetch(`${listener.endpoint}/assets/app.js`);
    expect(await asset.text()).toContain("frontend");
    expect((await fetch(`${listener.endpoint}/api/unknown`)).status).toBe(409);
    const claim = await fetch(`${listener.endpoint}/api/controller`, { method: "POST" });
    const { id } = (await claim.json()) as { id: string };
    expect(
      (
        await fetch(`${listener.endpoint}/api/unknown`, {
          headers: { "x-goldfinch-controller": id },
        })
      ).status,
    ).toBe(404);
    expect((await fetch(`${listener.endpoint}/secret.txt`)).status).toBe(404);
  } finally {
    await listener.close();
  }
});

it("negotiates gzip for standalone JavaScript and CSS without compressing other responses", async () => {
  await fixture(false);
  const root = await mkdtemp(join(testTempRoot(), "goldfinch-compressed-frontend-"));
  fixtures.push(root);
  const frontend = join(root, "frontend");
  await mkdir(join(frontend, "assets"), { recursive: true });
  const javascript = "export const message = 'frontend';\n".repeat(100);
  const css = ".example { color: rebeccapurple; }\n".repeat(100);
  await writeFile(join(frontend, "index.html"), "<h1>Frontend</h1>");
  await writeFile(join(frontend, "assets", "app.js"), javascript);
  await writeFile(join(frontend, "assets", "app.css"), css);
  const listener = await listen(root, frontend);
  try {
    allowFixtureOrigin(listener.endpoint);
    for (const [path, content, type] of [
      ["/assets/app.js", javascript, "javascript"],
      ["/assets/app.css", css, "css"],
    ] as const) {
      const response = await fetch(`${listener.endpoint}${path}`, {
        headers: { "accept-encoding": "gzip" },
        decompress: false,
      });
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain(type);
      expect(response.headers.get("content-encoding")).toBe("gzip");
      expect(response.headers.get("vary")).toContain("Accept-Encoding");
      const compressed = new Uint8Array(await response.arrayBuffer());
      expect(compressed.length).toBeLessThan(Buffer.byteLength(content));
      expect(new TextDecoder().decode(Bun.gunzipSync(compressed))).toBe(content);
    }

    const identity = await fetch(`${listener.endpoint}/assets/app.js`, {
      headers: { "accept-encoding": "gzip;q=0, *;q=1" },
      decompress: false,
    });
    expect(identity.headers.get("content-encoding")).toBeNull();
    expect(identity.headers.get("vary")).toContain("Accept-Encoding");
    expect(await identity.text()).toBe(javascript);
    const head = await fetch(`${listener.endpoint}/assets/app.js`, {
      method: "HEAD",
      headers: { "accept-encoding": "gzip" },
      decompress: false,
    });
    expect(head.status).toBe(200);
    expect(head.headers.get("content-encoding")).toBe("gzip");
    expect(await head.text()).toBe("");
    for (const path of ["/", "/api/unknown", "/assets/missing.js"]) {
      const response = await fetch(`${listener.endpoint}${path}`, {
        headers: { "accept-encoding": "gzip" },
        decompress: false,
      });
      expect(response.headers.get("content-encoding")).toBeNull();
    }
  } finally {
    await listener.close();
  }
});

it("serves another client while a released client's admitted action settles", async () => {
  await fixture(false);
  const root = await mkdtemp(join(testTempRoot(), "goldfinch-remote-controller-"));
  fixtures.push(root);
  const frontend = join(root, "frontend");
  await mkdir(frontend);
  await writeFile(join(frontend, "index.html"), "frontend");
  const entered = Promise.withResolvers<void>();
  const settle = Promise.withResolvers<void>();
  const listener = await listen(root, frontend, async (debug) => {
    entered.resolve();
    await settle.promise;
    return { settings: { ...defaultSettings, logging: { debug } }, nativeLogLevel: "unavailable" };
  });

  try {
    allowFixtureOrigin(listener.endpoint);
    const request = (path: string, init?: RequestInit) =>
      fetch(`${listener.endpoint}${path}`, init);
    const claim = () => request("/api/controller", { method: "POST" });
    const first = await claim();
    const { id } = (await first.json()) as { id: string };
    const headers = { origin: listener.endpoint, "x-goldfinch-controller": id };
    const pending = request("/api/settings/debug", {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ debug: true }),
    });
    await entered.promise;
    const second = await claim();
    expect(second.status).toBe(200);
    const { id: secondId } = (await second.json()) as { id: string };
    expect(secondId).not.toBe(id);
    expect((await request("/api/controller/release", { method: "POST", headers })).status).toBe(
      200,
    );
    expect((await request("/api/events?controller=" + id)).status).toBe(409);
    expect(
      (
        await request("/api/controller/heartbeat", {
          method: "POST",
          headers: { "x-goldfinch-controller": secondId },
        })
      ).status,
    ).toBe(200);
    settle.resolve();
    expect((await pending).status).toBe(200);
    expect(
      (
        await request("/api/controller/heartbeat", {
          method: "POST",
          headers: { "x-goldfinch-controller": secondId },
        })
      ).status,
    ).toBe(200);
  } finally {
    settle.resolve();
    await listener.close();
  }
});

it("keeps a Pi response running across controller release and reconnect", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const frontend = join(root, "frontend");
  await mkdir(frontend);
  await mkdir(join(root, "data"));
  await writeFile(join(frontend, "index.html"), "frontend");
  const { fauxProvider, fauxAssistantMessage } = await loadFaux();
  const provider = fauxProvider({ tokensPerSecond: 60, tokenSize: { min: 1, max: 1 } });
  const response = "A fake provider response continues after the first controller leaves.";
  const followUp = "The queued response also completes.";
  const releaseResponse = Promise.withResolvers<void>();
  provider.setResponses([
    async () => {
      await releaseResponse.promise;
      return fauxAssistantMessage(response.repeat(3));
    },
    fauxAssistantMessage(followUp),
  ]);
  const start = piSession.startPiSession;
  let runtime: AgentSession | undefined;
  const spy = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
    const result = await start(options);
    if (result) {
      runtime = result.session;
      runtime.agent.streamFunction = provider.provider.streamSimple;
    }
    return result;
  });
  const listener = await listen(root, frontend);
  let reader:
    | {
        read(): Promise<{ done: boolean; value?: Uint8Array }>;
        cancel(): Promise<void>;
      }
    | undefined;
  try {
    allowFixtureOrigin(listener.endpoint);
    const request = (path: string, init?: RequestInit) =>
      fetch(`${listener.endpoint}${path}`, init);
    const claim = async () =>
      ((await (await request("/api/controller", { method: "POST" })).json()) as { id: string }).id;
    const first = await claim();
    const action = (id: string, path: string, body: unknown) =>
      request(`/api/conversation/${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-goldfinch-controller": id },
        body: JSON.stringify(body),
      });
    const opened = await action(first, "open", { cwd });
    if (opened.status !== 202)
      throw new Error(`Cannot open fixture session (${opened.status}): ${await opened.text()}`);
    const { sessionId } = (await opened.json()) as { sessionId: string };
    const uploaded = await request(
      "/api/uploads?id=a0000000-0000-4000-8000-000000000003&name=sent.txt",
      {
        method: "POST",
        headers: { "content-type": "application/octet-stream", "x-goldfinch-controller": first },
        body: "sent attachment",
      },
    );
    expect(uploaded.status).toBe(200);
    const { path } = (await uploaded.json()) as { path: string };
    const session = await waitFor(() => runtime, "the Pi session to start");
    const promptBody = {
      sessionId,
      text: "Continue running",
      attachments: [{ type: "file", path }],
    };
    const prompt = await waitFor(async () => {
      const result = await action(first, "prompt", promptBody);
      return result.status !== 409 && result;
    }, "the session to accept the prompt");
    expect(prompt.status).toBe(202);
    await waitFor(() => session.isStreaming, "the Pi response to start");
    expect(
      (
        await action(first, "prompt", {
          sessionId,
          text: "Queued with attachment",
          mode: "followUp",
          attachments: [{ type: "file", path }],
        })
      ).status,
    ).toBe(202);
    expect(
      (
        await request("/api/controller/release", {
          method: "POST",
          headers: { "x-goldfinch-controller": first },
        })
      ).status,
    ).toBe(200);
    expect((await action(first, "prompt", { sessionId, text: "stale" })).status).toBe(409);
    const second = await claim();
    expect(second).not.toBe(first);
    const events = await request(`/api/events?controller=${second}&session=${sessionId}`, {
      signal: AbortSignal.timeout(waitLimitMs),
    });
    expect(events.status).toBe(200);
    const activeReader = events.body!.getReader();
    reader = activeReader;
    expect(session.isStreaming).toBe(true);
    releaseResponse.resolve();
    const decoder = new TextDecoder();
    let received = "";
    while (!received.includes(followUp)) {
      const next = await activeReader.read();
      if (next.done) throw new Error("Reconnected event stream ended before the response");
      received += decoder.decode(next.value, { stream: true });
    }
    expect(received).toContain("Continue running");
    expect(received).toContain("Queued with attachment");
    expect(received).not.toContain('"stale"');
    expect(provider.state.callCount).toBe(2);
    expect(await readFile(path, "utf8")).toBe("sent attachment");
  } finally {
    releaseResponse.resolve();
    await reader?.cancel();
    try {
      await listener.close();
    } finally {
      spy.mockRestore();
    }
  }
});

it("sends heartbeats on a remote event stream", async () => {
  await fixture(false);
  const root = await mkdtemp(join(testTempRoot(), "goldfinch-remote-heartbeat-"));
  fixtures.push(root);
  const frontend = join(root, "frontend");
  await mkdir(frontend);
  await writeFile(join(frontend, "index.html"), "frontend");
  const listener = await listen(root, frontend);
  let reader:
    | {
        read(): Promise<{ done: boolean; value?: Uint8Array }>;
        cancel(): Promise<void>;
      }
    | undefined;
  try {
    allowFixtureOrigin(listener.endpoint);
    const claim = await fetch(`${listener.endpoint}/api/controller`, { method: "POST" });
    const { id } = (await claim.json()) as { id: string };
    const response = await fetch(`${listener.endpoint}/api/events?controller=${id}`, {
      signal: AbortSignal.timeout(waitLimitMs),
    });
    const activeReader = response.body!.getReader();
    reader = activeReader;
    const decoder = new TextDecoder();
    let events = "";
    while (!events.includes("event: heartbeat\n")) {
      const read = await activeReader.read();
      if (read.done) throw new Error("Remote event stream ended before its heartbeat");
      events += decoder.decode(read.value, { stream: true });
    }
    expect(events).toContain("event: heartbeat\ndata: {}\n\n");
  } finally {
    await reader?.cancel();
    await listener.close();
  }
});

it("stops a released controller from receiving later state events", async () => {
  await fixture(false);
  const root = await mkdtemp(join(testTempRoot(), "goldfinch-stale-stream-"));
  fixtures.push(root);
  const frontend = join(root, "frontend");
  await mkdir(frontend);
  await writeFile(join(frontend, "index.html"), "frontend");
  const listener = await listen(root, frontend, async (debug) => ({
    settings: { ...defaultSettings, logging: { debug } },
    nativeLogLevel: "unavailable",
  }));
  let reader:
    | {
        read(): Promise<{ done: boolean; value?: Uint8Array }>;
        cancel(): Promise<void>;
      }
    | undefined;
  try {
    allowFixtureOrigin(listener.endpoint);
    const request = (path: string, init?: RequestInit) =>
      fetch(`${listener.endpoint}${path}`, init);
    const claim = () => request("/api/controller", { method: "POST" });
    const first = (await (await claim()).json()) as { id: string };
    const response = await request(`/api/events?controller=${first.id}`, {
      signal: AbortSignal.timeout(waitLimitMs),
    });
    const activeReader = response.body!.getReader();
    reader = activeReader;
    const decoder = new TextDecoder();
    let initial = "";
    while (!initial.includes("event: conversation-state\n")) {
      const read = await activeReader.read();
      if (read.done) throw new Error("Initial event stream ended");
      initial += decoder.decode(read.value, { stream: true });
    }
    const firstHeaders = { "x-goldfinch-controller": first.id };
    expect(
      (await request("/api/controller/release", { method: "POST", headers: firstHeaders })).status,
    ).toBe(200);
    const second = (await (await claim()).json()) as { id: string };
    const saved = await request("/api/settings/debug", {
      method: "POST",
      headers: { "content-type": "application/json", "x-goldfinch-controller": second.id },
      body: JSON.stringify({ debug: true }),
    });
    expect(saved.status).toBe(200);
    let remaining = "";
    while (true) {
      const read = await activeReader.read();
      if (read.done) break;
      remaining += decoder.decode(read.value, { stream: true });
    }
    expect(remaining).not.toContain("event: foundation-state\n");
  } finally {
    await reader?.cancel();
    await listener.close();
  }
});
