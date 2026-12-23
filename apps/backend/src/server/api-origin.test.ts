import { describe, expect, it } from "bun:test";
import { Hono } from "hono";
import { apiOrigin } from "./api-origin";

const endpoint = "http://127.0.0.1:1234";
const embedded = "http://tauri.localhost";

function app(remote = false, browserOrigins: string[] = []) {
  const instance = new Hono();
  instance.use(
    "/api/*",
    apiOrigin(() => (remote ? { remote: true, browserOrigins } : endpoint)),
  );
  instance.get("/api/events", (context) => context.text("event: foundation-state\n\n"));
  instance.post("/api/settings", (context) => context.json({ saved: true }));
  return instance;
}

describe("API origin authorization", () => {
  it("allows the embedded frontend to preflight and make API requests", async () => {
    const server = app();
    const preflight = await server.request(`${endpoint}/api/settings`, {
      method: "OPTIONS",
      headers: {
        origin: embedded,
        "access-control-request-method": "POST",
        "access-control-request-headers": "content-type",
      },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe(embedded);
    expect(preflight.headers.get("access-control-allow-methods")).toContain("POST");
    expect(preflight.headers.get("access-control-allow-headers")).toContain("content-type");
    for (const [path, method] of [
      ["/api/events", "GET"],
      ["/api/settings", "POST"],
    ] as const) {
      const response = await server.request(`${endpoint}${path}`, {
        method,
        headers: { origin: embedded },
      });
      expect(response.status).toBe(200);
      expect(response.headers.get("access-control-allow-origin")).toBe(embedded);
    }
  });

  it("does not grant access to other origins or alternate hosts", async () => {
    const server = app();
    for (const [url, origin] of [
      [`${endpoint}/api/events`, "http://example.test"],
      [`${endpoint}/api/events`, "http://tauri.localhost.example.test"],
      [`${endpoint}/api/events`, "null"],
      ["http://localhost:1234/api/events", embedded],
    ] as const) {
      const response = await server.request(url, { headers: { origin } });
      expect(response.status).toBe(403);
      expect(response.headers.get("access-control-allow-origin")).toBeNull();
    }
    const preflight = await server.request(`${endpoint}/api/settings`, {
      method: "OPTIONS",
      headers: { origin: "http://example.test", "access-control-request-method": "POST" },
    });
    expect(preflight.status).toBe(403);
    expect(preflight.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("supports matching remote and proxied origins without weakening local mode", async () => {
    const server = app(true);
    for (const [url, origin] of [
      ["http://192.0.2.1:8080/api/events", "http://192.0.2.1:8080"],
      ["http://[2001:db8::1]:8080/api/events", "http://[2001:db8::1]:8080"],
      ["http://localhost:8080/api/events", "http://localhost:8080"],
      ["http://workstation:8080/api/events", "http://workstation:8080"],
      ["http://app.localhost/api/events", "http://app.localhost"],
      ["http://workstation.local/api/events", "http://workstation.local"],
      ["http://workstation.lan/api/events", "http://workstation.lan"],
      ["http://workstation.home.arpa/api/events", "http://workstation.home.arpa"],
      ["http://proxy.internal/api/events", "https://proxy.internal"],
      ["http://workstation.example.ts.net/api/events", "https://workstation.example.ts.net"],
    ] as const) {
      expect((await server.request(url, { headers: { origin } })).status).toBe(200);
    }
    const embeddedRequest = await server.request("http://remote.example/api/events", {
      headers: { origin: embedded },
    });
    expect(embeddedRequest.status).toBe(200);
    expect(embeddedRequest.headers.get("access-control-allow-origin")).toBe(embedded);
    expect(embeddedRequest.headers.get("access-control-allow-credentials")).toBe("true");
    expect(
      (
        await server.request("http://remote.example/api/events", {
          headers: { origin: "http://unrelated.example" },
        })
      ).status,
    ).toBe(403);
  });

  it("requires configuration for a matching public host name", async () => {
    const url = "http://proxy.example/api/events";
    const headers = { origin: "https://proxy.example" };
    expect((await app(true).request(url, { headers })).status).toBe(403);
    expect((await app(true, [headers.origin]).request(url, { headers })).status).toBe(200);
  });

  it("allows only explicitly configured cross-origin browser frontends", async () => {
    const server = app(true, ["https://frontend.example"]);
    const origin = "https://frontend.example";
    const preflight = await server.request("http://backend.example/api/settings", {
      method: "OPTIONS",
      headers: { origin },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe(origin);
    expect(preflight.headers.get("access-control-allow-credentials")).toBe("true");
    expect(preflight.headers.get("access-control-allow-headers")).toContain(
      "x-goldfinch-controller",
    );
    const allowed = await server.request("http://backend.example/api/events", {
      headers: { origin },
    });
    expect(allowed.status).toBe(200);
    expect(allowed.headers.get("access-control-allow-origin")).toBe(origin);
    const denied = await server.request("http://backend.example/api/events", {
      headers: { origin: "https://other.example" },
    });
    expect(denied.status).toBe(403);
    expect(denied.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("allows a public browser origin when a proxy rewrites Host only if configured", async () => {
    const url = "http://127.0.0.1:1234/api/settings";
    const origin = "https://proxy.example";
    const request = { method: "POST", headers: { origin } };
    expect((await app(true).request(url, request)).status).toBe(403);
    expect((await app(true, [origin]).request(url, request)).status).toBe(200);
    expect(
      (
        await app(true, [origin]).request(url, {
          method: "POST",
          headers: { origin: "https://other.example" },
        })
      ).status,
    ).toBe(403);
  });
});
