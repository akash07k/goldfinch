import { afterEach, expect, it } from "bun:test";
import { defaultSettings } from "contracts";
import { Hono } from "hono";
import { cleanupFixtures, fixture } from "../../pi/test-fixture";
import { createFoundationHandler } from "../foundation";
import { createRemoteApi } from "./remote-api";

afterEach(cleanupFixtures);

it("fences a released controller without blocking another frontend", async () => {
  const entered = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const backend = new Hono();
  backend.get("/api/events", (context) => context.text("events"));
  backend.post("/api/action", async (context) => {
    entered.resolve();
    await finish.promise;
    return context.json({ ok: true });
  });
  const app = createRemoteApi(backend);
  const acquire = () => app.request("/api/controller", { method: "POST" });
  const claimed = await acquire();
  expect(claimed.status).toBe(200);
  const { id } = (await claimed.json()) as { id: string };
  const headers = { "x-goldfinch-controller": id };
  expect((await app.request("/api/events")).status).toBe(409);
  expect((await app.request(`/api/events?controller=${id}`)).status).toBe(200);
  expect((await app.request("/api/controller/heartbeat", { method: "POST", headers })).status).toBe(
    200,
  );
  const pending = app.request("/api/action", { method: "POST", headers });
  await entered.promise;
  const second = await acquire();
  expect(second.status).toBe(200);
  const secondId = ((await second.json()) as { id: string }).id;
  expect(secondId).not.toBe(id);
  expect((await app.request(`/api/events?controller=${secondId}`)).status).toBe(200);
  expect((await app.request("/api/controller/release", { method: "POST", headers })).status).toBe(
    200,
  );
  const stale = await app.request("/api/action", { method: "POST", headers });
  expect(stale.status).toBe(409);
  expect(await stale.json()).toMatchObject({
    error: { code: "controller-expired" },
  });
  expect(
    (
      await app.request("/api/controller/heartbeat", {
        method: "POST",
        headers: { "x-goldfinch-controller": secondId },
      })
    ).status,
  ).toBe(200);
  finish.resolve();
  expect((await pending).status).toBe(200);
  expect((await app.request(`/api/events?controller=${secondId}`)).status).toBe(200);
});

it("allows the desktop to preflight controller headers", async () => {
  const app = createRemoteApi(new Hono());
  const response = await app.request("/api/controller", {
    method: "OPTIONS",
    headers: { origin: "http://tauri.localhost" },
  });
  expect(response.status).toBe(204);
  expect(response.headers.get("access-control-allow-headers")).toContain("x-goldfinch-controller");
});

it("routes remote requests to the same backend without weakening local origin checks", async () => {
  const { root } = await fixture();
  const unused = async () => {
    throw new Error("Unexpected settings action");
  };
  const handler = createFoundationHandler(
    () => ({ type: "foundation-state", appVersion: "1", settings: defaultSettings }),
    () => "http://127.0.0.1:2345",
    () => {},
    unused,
    root,
    unused,
    unused,
    unused,
    unused,
  );
  try {
    const remote = createRemoteApi(handler.remoteBackend);
    const id = (
      (await (
        await remote.request("http://machine:9191/api/controller", {
          method: "POST",
        })
      ).json()) as { id: string }
    ).id;
    const request = {
      method: "GET",
      headers: { origin: "http://machine:9191", "x-goldfinch-controller": id },
    };
    const url = "http://machine:9191/api/conversation/visits";
    expect((await remote.request(url, request)).status).toBe(200);
    expect((await handler.app.request(url, request)).status).toBe(403);
    expect(
      (
        await remote.request(url, {
          ...request,
          headers: { ...request.headers, origin: "http://other.example" },
        })
      ).status,
    ).toBe(403);
  } finally {
    await handler.close();
  }
});
