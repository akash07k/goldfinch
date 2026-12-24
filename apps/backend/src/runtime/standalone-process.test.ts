import { expect, it } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { allowFixtureOrigin, cleanupFixtures, fixture } from "../pi/test-fixture";
import { readTextUntil } from "../test-support/streams";
import { testTempRoot } from "../test-support/temp";

it("runs the standalone entry point until an explicit shutdown signal", async () => {
  await fixture(false);
  const root = await mkdtemp(join(testTempRoot(), "goldfinch-standalone-process-"));
  const frontend = join(root, "web");
  await mkdir(frontend);
  await writeFile(join(frontend, "index.html"), "standalone process");
  const entry = join(root, "entry.ts");
  await writeFile(
    entry,
    `const deny = () => { throw new Error("Fixture blocked backend network access"); };
globalThis.fetch = Object.assign(deny, { preconnect: deny });
process.stdin.on("data", () => process.emit("SIGTERM"));
await import(${JSON.stringify(join(import.meta.dir, "..", "standalone.ts"))});`,
  );
  const reservation = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response(),
  });
  const port = reservation.port;
  await reservation.stop();
  const endpoint = `http://127.0.0.1:${port}`;
  const child = Bun.spawn(
    [
      process.execPath,
      entry,
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
      "--data-dir",
      join(root, "data"),
      "--frontend",
      frontend,
      "--sounds-dir",
      join(root, "sounds"),
    ],
    {
      cwd: root,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      env: process.env,
      windowsHide: true,
    },
  );
  try {
    const reader = child.stdout.getReader();
    const output = await readTextUntil(reader, `listening at ${endpoint}`);
    expect(output).toContain(`listening at ${endpoint}`);
    if (!output.includes("Backend logs: ")) await readTextUntil(reader, "Backend logs: ");
    allowFixtureOrigin(endpoint);
    expect(await (await fetch(endpoint)).text()).toBe("standalone process");
    await child.stdin.write("stop\n");
    await child.stdin.end();
    expect(await child.exited).toBe(0);
    expect(await new Response(child.stderr).text()).toContain("no authentication");
  } finally {
    if (child.exitCode === null) {
      child.kill();
      try {
        await child.stdin.end();
      } catch {}
      await child.exited;
    }
    await cleanupFixtures();
    await rm(root, { recursive: true, force: true });
  }
});
