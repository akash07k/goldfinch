import { describe, expect, it } from "bun:test";
import { Hono } from "hono";
import { createRemoteApi } from "./connection/remote-api";
import { backendUpdates } from "./backend-updates";

const assets = [
  { name: "Goldfinch-backend-windows-x64.zip" },
  { name: "Goldfinch-backend-linux-x64.tar.gz" },
];
const release = (version: string, prerelease = false, releaseAssets = assets) => ({
  tag_name: `v${version}`,
  draft: false,
  prerelease,
  assets: releaseAssets,
  body: `Notes for ${version}`,
});

async function connect(app: Hono) {
  const response = await app.request("/api/controller", { method: "POST" });
  const { id } = (await response.json()) as { id: string };
  return {
    get: (path: string) => app.request(path, { headers: { "x-goldfinch-controller": id } }),
    post: (path: string, body: unknown) =>
      app.request(path, {
        method: "POST",
        headers: { "x-goldfinch-controller": id, "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
  };
}

function remote(version: string, releases: () => Promise<Response>, standalone = true) {
  const backend = new Hono().route(
    "/api/backend-updates",
    backendUpdates(version, standalone, releases),
  );
  return createRemoteApi(backend);
}

describe("standalone backend update checks", () => {
  it("shares the temporary channel across controllers and resets it on restart", async () => {
    const fetchReleases = () => Promise.resolve(Response.json([]));
    const app = remote("1.2.3-beta.1", fetchReleases);
    const first = await connect(app);
    const second = await connect(app);
    expect(await (await first.get("/api/backend-updates")).json()).toEqual({
      target: "standalone",
      includePrerelease: true,
    });
    expect(
      (await first.post("/api/backend-updates/channel", { includePrerelease: false })).status,
    ).toBe(200);
    expect(await (await second.get("/api/backend-updates")).json()).toEqual({
      target: "standalone",
      includePrerelease: false,
    });
    const restarted = await connect(remote("1.2.3-beta.1", fetchReleases));
    expect(await (await restarted.get("/api/backend-updates")).json()).toEqual({
      target: "standalone",
      includePrerelease: true,
    });
    const stable = await connect(remote("1.2.3+build-1", fetchReleases));
    expect(await (await stable.get("/api/backend-updates")).json()).toEqual({
      target: "standalone",
      includePrerelease: false,
    });
    expect((await app.request("/api/backend-updates")).status).toBe(409);
  });

  it("selects only newer eligible versions with a matching standalone package", async () => {
    const app = remote("1.2.0", () =>
      Promise.resolve(
        Response.json([
          release("1.3.0-beta.2", true),
          release("1.2.5"),
          release("1.2.7", false, []),
          release("1.1.9"),
          release("1.4.0-beta.1", false),
          release("9.0.0-beta.01", true),
        ]),
      ),
    );
    const client = await connect(app);
    const stable = await client.post("/api/backend-updates/check", { includePrerelease: false });
    expect(await stable.json()).toEqual({
      status: "available",
      version: "1.2.5",
      notes: "Notes for 1.2.5",
    });
    await client.post("/api/backend-updates/channel", { includePrerelease: true });
    const prerelease = await client.post("/api/backend-updates/check", {
      includePrerelease: true,
    });
    expect(await prerelease.json()).toEqual({
      status: "available",
      version: "1.4.0-beta.1",
      notes: "Notes for 1.4.0-beta.1",
    });

    const newer = await connect(
      remote("2.0.0-beta.1", () =>
        Promise.resolve(Response.json([release("1.9.9"), release("2.0.0-alpha.1", true)])),
      ),
    );
    expect(
      await (await newer.post("/api/backend-updates/check", { includePrerelease: true })).json(),
    ).toEqual({ status: "none" });
    const prereleaseInstall = await connect(
      remote("1.3.0-beta.2", () =>
        Promise.resolve(Response.json([release("1.3.0-beta.3", true), release("1.3.0")])),
      ),
    );
    expect(
      await (
        await prereleaseInstall.post("/api/backend-updates/check", { includePrerelease: true })
      ).json(),
    ).toEqual({ status: "available", version: "1.3.0", notes: "Notes for 1.3.0" });
  });

  it("reports unavailable release notes without substituting another release's notes", async () => {
    const client = await connect(
      remote("1.0.0", () =>
        Promise.resolve(Response.json([release("1.1.0"), { ...release("1.2.0"), body: null }])),
      ),
    );
    const response = await client.post("/api/backend-updates/check", { includePrerelease: false });
    expect(await response.json()).toEqual({ status: "available", version: "1.2.0", notes: "" });
  });

  it("rejects stale channels and reports release-check failures", async () => {
    const app = remote("1.0.0", () => Promise.resolve(new Response("rate limit", { status: 403 })));
    const first = await connect(app);
    const second = await connect(app);
    await first.post("/api/backend-updates/channel", { includePrerelease: true });
    const stale = await second.post("/api/backend-updates/check", { includePrerelease: false });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ error: { code: "channel-changed" } });
    const failed = await first.post("/api/backend-updates/check", { includePrerelease: true });
    expect(failed.status).toBe(502);
    expect(await failed.json()).toMatchObject({
      error: { message: expect.stringContaining("403") },
    });
    const invalid = await first.post("/api/backend-updates/channel", { includePrerelease: "yes" });
    expect(invalid.status).toBe(400);
  });

  it("does not return an obsolete result when the channel changes during a check", async () => {
    const response = Promise.withResolvers<Response>();
    const started = Promise.withResolvers<void>();
    const app = remote("1.0.0", () => {
      started.resolve();
      return response.promise;
    });
    const first = await connect(app);
    const second = await connect(app);
    const checking = first.post("/api/backend-updates/check", { includePrerelease: false });
    await started.promise;
    await second.post("/api/backend-updates/channel", { includePrerelease: true });
    response.resolve(Response.json([release("1.1.0")]));
    expect((await checking).status).toBe(409);
  });

  it("reports malformed release lists rather than claiming there is no update", async () => {
    const client = await connect(remote("1.0.0", () => Promise.resolve(Response.json([{}]))));
    const response = await client.post("/api/backend-updates/check", { includePrerelease: false });
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({
      error: { message: expect.stringContaining("invalid release") },
    });
  });

  it("identifies a desktop-owned backend without offering a separate check", async () => {
    const client = await connect(remote("1.0.0", () => Promise.resolve(Response.json([])), false));
    expect(await (await client.get("/api/backend-updates")).json()).toEqual({ target: "desktop" });
    expect(
      (await client.post("/api/backend-updates/check", { includePrerelease: false })).status,
    ).toBe(409);
  });
});
