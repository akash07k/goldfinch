import { afterEach, expect, it } from "bun:test";
import { rejects } from "node:assert/strict";
import { allowFixtureOrigin, cleanupFixtures, fixture } from "./test-fixture";

afterEach(cleanupFixtures);

it("blocks unregistered requests while allowing a registered loopback fixture", async () => {
  await fixture(false);
  expect(() => fetch("https://api.anthropic.com/v1/messages")).toThrow(
    /Pi fixture blocked request/,
  );
  expect(() => fetch.preconnect("https://api.anthropic.com")).toThrow(/Pi fixture blocked request/);
  expect(() => fetch("http://127.0.0.1:9931/v1")).toThrow(/Pi fixture blocked request/);
  expect(() => fetch.preconnect("http://127.0.0.1:9931")).toThrow(/Pi fixture blocked request/);
  expect(() => allowFixtureOrigin("https://api.anthropic.com")).toThrow(
    /explicit local HTTP origin/,
  );

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) =>
      new URL(request.url).pathname === "/redirect"
        ? Response.redirect("https://api.anthropic.com/v1/messages")
        : new Response("fixture"),
  });
  const origin = server.url;
  try {
    expect(() => fetch(origin)).toThrow(/Pi fixture blocked request/);
    allowFixtureOrigin(origin);
    expect(await (await fetch(origin)).text()).toBe("fixture");
    await rejects(fetch(new URL("/redirect", origin)));
  } finally {
    await server.stop(true);
  }
  await cleanupFixtures();
  await fixture(false);
  expect(() => fetch(origin)).toThrow(/Pi fixture blocked request/);
});
