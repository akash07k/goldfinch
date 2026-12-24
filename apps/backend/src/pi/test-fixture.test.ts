import { afterEach, expect, it, spyOn } from "bun:test";
import { rejects } from "node:assert/strict";
import { mkdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { testTempRoot } from "../test-support/temp";
import { allowFixtureOrigin, cleanupFixtures, fixture } from "./test-fixture";

afterEach(cleanupFixtures);

it("blocks unregistered requests while allowing a registered loopback fixture", async () => {
  const parent = process.env.GOLDFINCH_PI_FIXTURE_PARENT;
  const previousTemp = tmpdir();
  const { root } = await fixture(false);
  expect(dirname(root)).toBe(await realpath(parent ?? testTempRoot()));
  expect(tmpdir()).toBe(join(root, "temp"));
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
  expect(tmpdir()).toBe(previousTemp);
  await fixture(false);
  expect(() => fetch(origin)).toThrow(/Pi fixture blocked request/);
});

it("rejects a relative fixture parent", async () => {
  const previous = process.env.GOLDFINCH_PI_FIXTURE_PARENT;
  process.env.GOLDFINCH_PI_FIXTURE_PARENT = "relative";
  try {
    await rejects(fixture(false), /Pi fixture parent must be an absolute path/);
  } finally {
    if (previous === undefined) delete process.env.GOLDFINCH_PI_FIXTURE_PARENT;
    else process.env.GOLDFINCH_PI_FIXTURE_PARENT = previous;
  }
});

it("rejects a fixture parent outside the Goldfinch fixture root", async () => {
  await rejects(
    fixture(false, dirname(testTempRoot())),
    /must be inside the Goldfinch fixture root/,
  );
});

it.skipIf(process.platform !== "win32")(
  "reports remaining paths and the original error when fixture cleanup fails",
  async () => {
    const { root } = await fixture(false);
    const held = join(root, "held");
    await mkdir(held);
    const child = Bun.spawn(
      [process.execPath, "-e", "process.stdout.write('ready'); process.stdin.resume()"],
      { cwd: held, stdin: "pipe", stdout: "pipe", stderr: "pipe" },
    );
    try {
      await child.stdout.getReader().read();
      // Skip the waits between cleanup retries; the folder stays busy throughout.
      const sleep = spyOn(Bun, "sleep").mockResolvedValue(undefined);
      await rejects(cleanupFixtures(), (error: unknown) => {
        expect(error).toBeInstanceOf(Error);
        if (!(error instanceof Error)) return false;
        expect(error.message).toContain('"held"');
        expect(error.cause).toMatchObject({ code: "EBUSY" });
        return true;
      }).finally(() => sleep.mockRestore());
    } finally {
      await child.stdin.end();
      await child.exited;
      await rm(root, { recursive: true, force: true });
    }
  },
);
