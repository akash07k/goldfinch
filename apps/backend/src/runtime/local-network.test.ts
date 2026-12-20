import { afterEach, expect, it } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { reset } from "@logtape/logtape";
import { allowFixtureOrigin, cleanupFixtures, fixture } from "../pi/test-fixture";
import { startBackendRuntime } from "./startup";

afterEach(async () => {
  await reset();
  await cleanupFixtures();
});

async function runtimeFixture(browser = false) {
  const { root } = await fixture();
  const runDirectory = join(root, "logs");
  await mkdir(runDirectory);
  const frontendDirectory = browser ? join(root, "web") : undefined;
  if (frontendDirectory) {
    await mkdir(frontendDirectory);
    await writeFile(join(frontendDirectory, "index.html"), "browser frontend");
  }
  const start = {
    type: "start" as const,
    dataRoot: join(root, "data"),
    runDirectory,
    runId: "test-run",
    soundsDirectory: join(root, "sounds"),
    ...(frontendDirectory && { frontendDirectory }),
    appVersion: "0.1.0",
  };
  const statuses: { active: boolean; error?: string }[] = [];
  const launch = () =>
    startBackendRuntime(
      start,
      new AbortController().signal,
      () => {},
      async () => {},
      undefined,
      undefined,
      (status) => statuses.push(status),
    );
  return { launch, statuses };
}

it("restores enabled Local network access and browser assets after restart", async () => {
  const { launch, statuses } = await runtimeFixture(true);
  const available = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const port = available.port;
  await available.stop(true);
  if (port === undefined) throw new Error("The available port was not assigned.");
  const first = await launch();
  allowFixtureOrigin(first.endpoint);
  try {
    const updates = await fetch(`${first.endpoint}/api/backend-updates`);
    expect(updates.status).toBe(200);
    expect(await updates.json()).toEqual({ target: "desktop" });
    expect(
      (
        await fetch(`${first.endpoint}/api/backend-updates`, {
          headers: { origin: "https://untrusted.example" },
        })
      ).status,
    ).toBe(403);
    const response = await fetch(`${first.endpoint}/api/local-network`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled: true, port }),
    });
    expect(response.status).toBe(200);
    expect(statuses.at(-1)).toEqual({ active: true });
  } finally {
    await first.close();
  }
  await reset();
  const second = await launch();
  allowFixtureOrigin(second.endpoint);
  const networkEndpoint = `http://127.0.0.1:${port}`;
  allowFixtureOrigin(networkEndpoint);
  try {
    expect(statuses.at(-1)).toEqual({ active: true });
    expect(await (await fetch(`${second.endpoint}/api/local-network`)).json()).toMatchObject({
      active: true,
      preference: { enabled: true, port },
    });
    expect(await (await fetch(networkEndpoint)).text()).toBe("browser frontend");
    expect((await fetch(`${networkEndpoint}/api/backend-updates`)).status).toBe(409);
    const claim = await fetch(`${networkEndpoint}/api/controller`, { method: "POST" });
    const { id } = (await claim.json()) as { id: string };
    const updates = await fetch(`${networkEndpoint}/api/backend-updates`, {
      headers: { "x-goldfinch-controller": id },
    });
    expect(await updates.json()).toEqual({ target: "desktop" });
    expect(
      (
        await fetch(`${networkEndpoint}/api/backend-updates`, {
          headers: { "x-goldfinch-controller": id, origin: "https://untrusted.example" },
        })
      ).status,
    ).toBe(403);
  } finally {
    await second.close();
  }
});

it("remembers a failed Local network choice and reports it again after restart", async () => {
  const { launch, statuses } = await runtimeFixture();
  const first = await launch();
  expect(statuses).toEqual([{ active: false }]);
  allowFixtureOrigin(first.endpoint);
  try {
    const current = await fetch(`${first.endpoint}/api/local-network`);
    expect(await current.json()).toMatchObject({
      active: false,
      preference: { enabled: false, port: 4771 },
    });
    const response = await fetch(`${first.endpoint}/api/local-network`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled: true, port: 4771 }),
    });
    expect(response.status).toBe(500);
    expect(statuses.at(-1)).toEqual({
      active: false,
      error: "The packaged browser frontend is unavailable.",
    });
    expect(await (await fetch(`${first.endpoint}/api/local-network`)).json()).toMatchObject({
      active: false,
      preference: { enabled: true, port: 4771 },
      error: "The packaged browser frontend is unavailable.",
    });
  } finally {
    await first.close();
  }
  await reset();
  const second = await launch();
  expect(statuses.at(-1)).toEqual({
    active: false,
    error: "The packaged browser frontend is unavailable.",
  });
  allowFixtureOrigin(second.endpoint);
  try {
    expect(await (await fetch(`${second.endpoint}/api/local-network`)).json()).toMatchObject({
      active: false,
      preference: { enabled: true, port: 4771 },
      error: "The packaged browser frontend is unavailable.",
    });
    const response = await fetch(`${second.endpoint}/api/local-network`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled: false, port: 4771 }),
    });
    expect(response.status).toBe(200);
    expect(statuses.at(-1)).toEqual({ active: false });
    expect(await response.json()).toMatchObject({
      active: false,
      preference: { enabled: false, port: 4771 },
    });
  } finally {
    await second.close();
  }
});
