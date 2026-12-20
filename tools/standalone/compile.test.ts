import { afterEach, beforeEach, expect, it } from "bun:test";
import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { compileBackend } from "../portable/compile";
import { inspectArtifact, inspectionBuildPaths } from "../release/inspect";
import { inTestDirectory, isolateTestTemp, testTempRoot } from "../test-temp";

const fixtures: string[] = [];
let restoreTemp: () => void;

beforeEach(() => {
  restoreTemp = isolateTestTemp();
});
afterEach(async () => {
  try {
    for (const root of fixtures.splice(0)) await rm(root, { recursive: true, force: true });
  } finally {
    restoreTemp();
  }
});

const windowsTest = process.platform === "win32" ? it : it.skip;
windowsTest(
  "cross-compiles the standalone backend for Linux",
  async () => {
    const output = await mkdtemp(join(testTempRoot(), "goldfinch-linux-compile-"));
    fixtures.push(output);
    const result = await inTestDirectory(output, () =>
      compileBackend(resolve(import.meta.dir, "..", ".."), output, "standalone", "linux-x64"),
    );
    expect(result.backend).toBe(join(output, "goldfinch-backend"));
    expect([...new Uint8Array(await Bun.file(result.backend).slice(0, 4).arrayBuffer())]).toEqual([
      0x7f, 0x45, 0x4c, 0x46,
    ]);
  },
  60_000,
);

it("compiles the standalone backend entry point", async () => {
  const output = await mkdtemp(join(testTempRoot(), "goldfinch-standalone-compile-"));
  fixtures.push(output);
  const result = await inTestDirectory(output, () =>
    compileBackend(resolve(import.meta.dir, "..", ".."), output, "standalone"),
  );
  await inspectArtifact(output, inspectionBuildPaths());
  const frontend = join(output, "web");
  const guard = join(output, "guard.js");
  const marker = join(output, "guard-active");
  const imageResult = join(output, "image-result.json");
  await mkdir(frontend);
  await mkdir(join(output, "photon"));
  await copyFile(result.photon, join(output, "photon", "photon_rs_bg.wasm"));
  await writeFile(join(frontend, "index.html"), "compiled standalone frontend");
  await writeFile(
    guard,
    `const deny = () => { throw new Error("Compiled fixture blocked network access"); };
globalThis.fetch = Object.assign(deny, { preconnect: deny });
try {
  globalThis.fetch("https://example.invalid");
  throw new Error("Compiled fixture network guard failed");
} catch (error) {
  if (error.message !== "Compiled fixture blocked network access") throw error;
}
require("node:fs").writeFileSync(${JSON.stringify(marker)}, "active");
process.env.BUN_OPTIONS = "";
const imageWorker = new (require("node:worker_threads").Worker)("./src/utils/image-resize-worker.ts");
imageWorker.once("message", (message) => require("node:fs").writeFileSync(${JSON.stringify(imageResult)}, JSON.stringify(message)));
imageWorker.once("error", (error) => require("node:fs").writeFileSync(${JSON.stringify(imageResult)}, JSON.stringify({ error: error.message })));
imageWorker.postMessage({
  inputBytes: new Uint8Array(require("node:fs").readFileSync(${JSON.stringify(join(resolve(import.meta.dir, "..", ".."), "apps", "desktop", "src-tauri", "icons", "32x32.png"))})),
  mimeType: "image/png",
});
process.stdin.on("data", () => process.emit("SIGTERM"));`,
  );
  const reservation = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const port = reservation.port;
  await reservation.stop();
  const endpoint = `http://127.0.0.1:${port}`;
  const backend = Bun.spawn(
    [
      result.backend,
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
      "--data-dir",
      join(output, "data"),
      "--frontend",
      frontend,
      "--sounds-dir",
      join(output, "sounds"),
    ],
    {
      env: {
        SYSTEMROOT: process.env.SYSTEMROOT,
        PATH: process.env.PATH,
        HOME: output,
        USERPROFILE: output,
        APPDATA: output,
        LOCALAPPDATA: output,
        PI_CODING_AGENT_DIR: join(output, "agent"),
        PI_OFFLINE: "1",
        BUN_OPTIONS: `--require=${guard}`,
      },
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    },
  );
  try {
    const first = await backend.stdout.getReader().read();
    expect(new TextDecoder().decode(first.value)).toContain(`listening at ${endpoint}`);
    expect(await Bun.file(marker).text()).toBe("active");
    expect(await (await fetch(endpoint)).text()).toBe("compiled standalone frontend");
    const claim = await fetch(`${endpoint}/api/controller`, { method: "POST" });
    const { id } = (await claim.json()) as { id: string };
    const headers = { "content-type": "application/json", "x-goldfinch-controller": id };
    const status = await fetch(`${endpoint}/api/backend-updates`, { headers });
    const updates = (await status.json()) as { target: string; includePrerelease: boolean };
    expect(updates.target).toBe("standalone");
    expect(typeof updates.includePrerelease).toBe("boolean");
    const check = await fetch(`${endpoint}/api/backend-updates/check`, {
      method: "POST",
      headers,
      body: JSON.stringify({ includePrerelease: updates.includePrerelease }),
    });
    expect(check.status).toBe(502);
    expect(await check.json()).toMatchObject({
      error: { code: "update-check-failed" },
    });
    const deadline = Date.now() + 10_000;
    while (!existsSync(imageResult) && Date.now() < deadline) await Bun.sleep(50);
    const image = JSON.parse(await readFile(imageResult, "utf8"));
    expect(image.result).toMatchObject({ width: 32, height: 32 });
    await backend.stdin.write("stop\n");
    await backend.stdin.end();
    expect(await backend.exited).toBe(0);
    expect(await new Response(backend.stderr).text()).toContain("no authentication");
  } finally {
    if (backend.exitCode === null) {
      await backend.stdin.write("stop\n");
      await backend.stdin.end();
      await backend.exited;
    }
  }
}, 60_000);
