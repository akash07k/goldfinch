import { afterEach, expect, it } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ProjectTrustStore } from "@earendil-works/pi-coding-agent";
import { defaultSettings } from "contracts";
import { allowFixtureOrigin, cleanupFixtures, fixture } from "../pi/test-fixture";
import { startFoundationListener } from "./listener";

afterEach(cleanupFixtures);

async function browserAssets(root: string) {
  const frontend = join(root, "web");
  await mkdir(frontend);
  await writeFile(join(frontend, "index.html"), "browser frontend");
  return frontend;
}

function localListener(
  root: string,
  updateDebug?: Parameters<typeof startFoundationListener>[3],
  networkSettings = false,
) {
  const unused = async () => {
    throw new Error("Unexpected settings action");
  };
  return startFoundationListener(
    join(root, "sounds"),
    () => ({ type: "foundation-state", appVersion: "1", settings: defaultSettings }),
    (error) => {
      throw error;
    },
    updateDebug ?? unused,
    root,
    unused,
    unused,
    unused,
    unused,
    undefined,
    undefined,
    undefined,
    undefined,
    networkSettings
      ? {
          frontendDirectory: join(root, "web"),
          save: async () => {},
        }
      : undefined,
  );
}

it("compresses browser assets served through Local network access", async () => {
  const { root } = await fixture(false);
  const frontend = await browserAssets(root);
  await mkdir(join(frontend, "assets"));
  const javascript = "console.log('frontend');\n".repeat(100);
  await writeFile(join(frontend, "assets", "app.js"), javascript);
  const listener = await localListener(root);
  try {
    const endpoint = await listener.enableNetwork({ hostname: "127.0.0.1", port: 0, frontend });
    allowFixtureOrigin(endpoint);
    const response = await fetch(`${endpoint}/assets/app.js`, {
      headers: { "accept-encoding": "gzip" },
      decompress: false,
    });
    expect(response.headers.get("content-encoding")).toBe("gzip");
    expect(response.headers.get("vary")).toContain("Accept-Encoding");
    const compressed = new Uint8Array(await response.arrayBuffer());
    expect(new TextDecoder().decode(Bun.gunzipSync(compressed))).toBe(javascript);
  } finally {
    await listener.close();
  }
});

it("exposes the running Local backend and disconnects remote clients without stopping it", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const frontend = await browserAssets(root);
  const listener = await localListener(root, undefined, true);
  try {
    allowFixtureOrigin(listener.endpoint);
    const local = (path: string, init?: RequestInit) => fetch(`${listener.endpoint}${path}`, init);
    expect((await local("/")).status).toBe(404);
    const opened = await local("/api/conversation/open", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ cwd }),
    });
    expect(opened.status).toBe(202);
    const { sessionId } = (await opened.json()) as { sessionId: string };
    expect(
      (await local("/api/local-network", { headers: { origin: "http://untrusted.invalid" } }))
        .status,
    ).toBe(403);
    const occupied = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
    try {
      if (occupied.port === undefined) throw new Error("The occupied port was not assigned.");
      const failure = await listener
        .enableNetwork({ hostname: "127.0.0.1", port: occupied.port, frontend })
        .then(
          () => null,
          (error: unknown) => error,
        );
      expect(failure).toBeInstanceOf(Error);
    } finally {
      await occupied.stop(true);
    }
    const remoteEndpoint = await listener.enableNetwork({
      hostname: "127.0.0.1",
      port: 0,
      frontend,
    });
    allowFixtureOrigin(remoteEndpoint);
    const remote = (path: string, init?: RequestInit) => fetch(`${remoteEndpoint}${path}`, init);
    expect(await (await remote("/")).text()).toBe("browser frontend");
    expect(
      (
        await remote("/api/controller", {
          method: "POST",
          headers: { origin: "http://untrusted.invalid" },
        })
      ).status,
    ).toBe(403);
    const id = (
      (await (await remote("/api/controller", { method: "POST" })).json()) as {
        id: string;
      }
    ).id;
    expect(listener.connectedFrontends()).toBe(1);
    expect(await listener.prepareQuit()).toMatchObject({ connectedFrontends: 1 });
    expect((await remote("/api/controller", { method: "POST" })).status).toBe(503);
    expect(
      (
        await remote("/api/controller/heartbeat", {
          method: "POST",
          headers: { "x-goldfinch-controller": id },
        })
      ).status,
    ).toBe(200);
    listener.cancelQuit();
    const reconnected = await remote("/api/controller", { method: "POST" });
    expect(reconnected.status).toBe(200);
    const resumed = ((await reconnected.json()) as { id: string }).id;
    await remote("/api/controller/release", {
      method: "POST",
      headers: { "x-goldfinch-controller": resumed },
    });
    expect(
      (await remote("/api/local-network", { headers: { "x-goldfinch-controller": id } })).status,
    ).toBe(404);
    const events = await remote(`/api/events?controller=${id}&session=${sessionId}`);
    const reader = events.body!.getReader();
    let received = "";
    while (!received.includes(sessionId)) {
      const next = await reader.read();
      if (next.done) throw new Error("Remote event stream ended before the session appeared.");
      received += new TextDecoder().decode(next.value);
    }
    expect(received).toContain("foundation-state");
    await listener.disableNetwork();
    expect(listener.connectedFrontends()).toBe(0);
    await reader.cancel();
    const localEvents = await local("/api/events");
    const localReader = localEvents.body!.getReader();
    let localState = "";
    while (!localState.includes(sessionId)) {
      const next = await localReader.read();
      if (next.done) throw new Error("Local event stream ended before the session appeared.");
      localState += new TextDecoder().decode(next.value);
    }
    expect(localState).toContain("foundation-state");
    await localReader.cancel();
    const restarted = await listener.enableNetwork({
      hostname: "127.0.0.1",
      port: 0,
      frontend,
    });
    allowFixtureOrigin(restarted);
    const stale = await fetch(`${restarted}/api/controller/heartbeat`, {
      method: "POST",
      headers: { "x-goldfinch-controller": id },
    });
    expect(stale.status).toBe(409);
  } finally {
    await listener.close();
  }
});

it("notifies an active remote event stream before closing the Local backend", async () => {
  const { root } = await fixture();
  const frontend = await browserAssets(root);
  const listener = await localListener(root);
  let closed = false;
  try {
    const endpoint = await listener.enableNetwork({ hostname: "127.0.0.1", port: 0, frontend });
    allowFixtureOrigin(endpoint);
    const remote = (path: string, init?: RequestInit) => fetch(`${endpoint}${path}`, init);
    const id = (
      (await (await remote("/api/controller", { method: "POST" })).json()) as {
        id: string;
      }
    ).id;
    const reader = (await remote(`/api/events?controller=${id}`)).body!.getReader();
    let received = "";
    while (!received.includes("conversation-state")) {
      const next = await reader.read();
      if (next.done) throw new Error("Remote event stream ended before its initial state.");
      received += new TextDecoder().decode(next.value);
    }
    const closing = listener.close();
    while (!received.includes("backend-shutdown")) {
      const next = await reader.read();
      if (next.done) throw new Error("Remote event stream ended without a shutdown notice.");
      received += new TextDecoder().decode(next.value);
    }
    expect(received).toContain('data: {"type":"backend-shutdown"}');
    await closing;
    closed = true;
    await reader.cancel();
  } finally {
    if (!closed) await listener.close();
  }
});

it("lets an admitted remote action finish after network access is disabled", async () => {
  const { root } = await fixture();
  const frontend = await browserAssets(root);
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const finished = Promise.withResolvers<void>();
  let updates = 0;
  const listener = await localListener(root, async () => {
    updates++;
    entered.resolve();
    await release.promise;
    finished.resolve();
    return { settings: defaultSettings, nativeLogLevel: "sent" };
  });
  try {
    const endpoint = await listener.enableNetwork({ hostname: "127.0.0.1", port: 0, frontend });
    allowFixtureOrigin(endpoint);
    const id = (
      (await (await fetch(`${endpoint}/api/controller`, { method: "POST" })).json()) as {
        id: string;
      }
    ).id;
    const result = fetch(`${endpoint}/api/settings/debug`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goldfinch-controller": id },
      body: JSON.stringify({ debug: true }),
    }).then(
      (response) => response,
      (error: unknown) => error,
    );
    await entered.promise;
    await listener.disableNetwork();
    expect(listener.connectedFrontends()).toBe(0);
    release.resolve();
    await finished.promise;
    // Disabling the network cuts the remote connection; the client never receives a response.
    expect(await result).toBeInstanceOf(Error);
    expect(updates).toBe(1);
  } finally {
    release.resolve();
    await listener.close();
  }
});

it("does not start a network listener while the Local backend is closing", async () => {
  const { root } = await fixture();
  const frontend = await browserAssets(root);
  const listener = await localListener(root);
  const enabling = listener.enableNetwork({ hostname: "127.0.0.1", port: 0, frontend }).then(
    () => null,
    (error: unknown) => error,
  );
  await listener.close();
  const failure = await enabling;
  expect(failure).toBeInstanceOf(Error);
  expect(failure).toMatchObject({ message: expect.stringContaining("shutting down") });
});
