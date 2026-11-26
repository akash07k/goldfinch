import { afterEach, expect, it } from "bun:test";
import { rejects } from "node:assert/strict";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { compileBackend } from "./compile";

const fixtures: string[] = [];

afterEach(async () => {
  for (const root of fixtures.splice(0)) await rm(root, { recursive: true, force: true });
});

it("reports an unavailable Pi installation without installing it", async () => {
  const root = await mkdtemp(join(tmpdir(), "goldfinch-compile-test-"));
  fixtures.push(root);
  await rejects(compileBackend(root, join(root, "output")), /frozen-lockfile workspace setup/);
});

it("compiles the standalone backend entry point", async () => {
  const output = await mkdtemp(join(tmpdir(), "goldfinch-standalone-compile-"));
  fixtures.push(output);
  const result = await compileBackend(resolve(import.meta.dir, "..", ".."), output, "standalone");
  const frontend = join(output, "web");
  const guard = join(output, "guard.js");
  const marker = join(output, "guard-active");
  await mkdir(frontend);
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
    },
  );
  try {
    const first = await backend.stdout.getReader().read();
    expect(new TextDecoder().decode(first.value)).toContain(`listening at ${endpoint}`);
    expect(await Bun.file(marker).text()).toBe("active");
    expect(await (await fetch(endpoint)).text()).toBe("compiled standalone frontend");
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

it("compiles the backend and loads the bundled llama provider and client", async () => {
  const output = await mkdtemp(join(tmpdir(), "goldfinch-compile-test-"));
  fixtures.push(output);
  const result = await compileBackend(resolve(import.meta.dir, "..", ".."), output);
  expect(await Bun.file(result.backend).exists()).toBe(true);
  expect(await Bun.file(result.llama).exists()).toBe(true);
  const piSource = result.piDirectory.replaceAll("\\", "/").toLowerCase();
  for (const path of [result.backend, result.llama]) {
    const contents = (await readFile(path)).toString("latin1").toLowerCase();
    expect(contents).not.toContain(piSource);
  }
  const pi = join(output, "pi");
  await mkdir(pi);
  await copyFile(result.llama, join(pi, "llama-provider.js"));

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: output,
    USERPROFILE: output,
    APPDATA: output,
    LOCALAPPDATA: output,
    GOLDFINCH_PI_RESOURCES: pi,
  };
  delete env.PI_PACKAGE_DIR;
  delete env.BUN_BE_BUN;
  const version = Bun.spawn([result.backend, "--version"], {
    env: { ...env, BUN_BE_BUN: "1" },
    stdout: "pipe",
    stderr: "pipe",
  });
  expect(await version.exited).toBe(0);
  expect((await new Response(version.stdout).text()).trim()).toBe(Bun.version);

  const backend = Bun.spawn([result.backend], {
    env,
    stdout: "pipe",
    stderr: "pipe",
  });
  expect(await backend.exited).toBe(1);
  expect(await new Response(backend.stderr).text()).toContain(
    "Backend requires a session owner and native control pipe",
  );

  const entry = join(output, "llama-test.js");
  await writeFile(
    entry,
    `import { llamaExtension, loadBundledLlamaClient, loadBundledHuggingFace } from ${JSON.stringify(resolve(import.meta.dir, "..", "..", "apps", "backend", "src", "pi", "providers", "builtin", "llama.ts"))};
await llamaExtension.factory({ registerProvider(provider) {
  if (provider.id !== "llama.cpp") throw new Error("Wrong provider");
  console.log(provider.id);
} });
const Client = await loadBundledLlamaClient();
const client = new Client(process.env.TEST_ROUTER, "fixture-key");
if ((await client.list())[0]?.status.value !== "unloaded") throw new Error("Wrong initial state");
if ((await client.loadAndWait("fixture", () => {})).status.value !== "loaded") throw new Error("Model did not load");
console.log("client loaded fixture");
await client.unloadAndWait("fixture");
if ((await client.list())[0]?.status.value !== "unloaded") throw new Error("Model did not unload");
console.log("client unloaded fixture");
const { Client: HuggingFace, findToken } = await loadBundledHuggingFace();
if (await findToken({ HF_TOKEN: " fixture-key " }) !== "fixture-key") throw new Error("Token discovery failed");
const huggingFace = new HuggingFace("fixture-key", process.env.TEST_ROUTER);
if ((await huggingFace.search("fixture"))[0]?.id !== "owner/fixture") throw new Error("Search failed");
const details = await huggingFace.details("owner/fixture");
if (details.gated !== "auto" || details.quantizations[0]?.name !== "Q4_K_M") throw new Error("Details failed");
console.log("Hugging Face helpers loaded fixture");`,
  );
  const executable = join(output, "llama-test.exe");
  const compiled = await Bun.build({
    entrypoints: [entry],
    target: "bun",
    compile: { outfile: executable, executablePath: process.execPath, execArgv: ["--no-install"] },
  });
  if (!compiled.success) throw new AggregateError(compiled.logs, "Cannot build llama fixture");
  let loaded = false;
  const requests: string[] = [];
  const router = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      requests.push(`${request.method} ${path}`);
      if (request.headers.get("authorization") !== "Bearer fixture-key")
        return new Response("Unauthorized", { status: 401 });
      if (request.method === "GET" && path === "/api/models")
        return Response.json([{ id: "owner/fixture", downloads: 10 }]);
      if (request.method === "GET" && path === "/api/models/owner/fixture")
        return Response.json({
          id: "owner/fixture",
          gated: "auto",
          siblings: [{ rfilename: "fixture-Q4_K_M.gguf", size: 100 }],
        });
      if (request.method === "GET" && path === "/models")
        return Response.json({
          data: [{ id: "fixture", status: { value: loaded ? "loaded" : "unloaded" } }],
        });
      if (request.method === "POST" && path === "/models/load") {
        const body: unknown = await request.json();
        if (
          typeof body !== "object" ||
          body === null ||
          !("model" in body) ||
          body.model !== "fixture"
        )
          return new Response("Bad model", { status: 400 });
        loaded = true;
        return Response.json({});
      }
      if (request.method === "POST" && path === "/models/unload") {
        loaded = false;
        return Response.json({});
      }
      return new Response("Not found", { status: 404 });
    },
  });
  try {
    const llama = Bun.spawn([executable], {
      env: { ...env, TEST_ROUTER: `http://127.0.0.1:${router.port}` },
      stdout: "pipe",
      stderr: "pipe",
    });
    const status = await llama.exited;
    const error = await new Response(llama.stderr).text();
    expect({ status, error }).toEqual({ status: 0, error: "" });
    expect((await new Response(llama.stdout).text()).trim()).toBe(
      "llama.cpp\nclient loaded fixture\nclient unloaded fixture\nHugging Face helpers loaded fixture",
    );
    expect(requests).toContain("POST /models/load");
    expect(requests.filter((request) => request === "POST /models/unload")).toHaveLength(1);
  } finally {
    await router.stop(true);
  }
  for (const resources of [undefined, "relative"]) {
    const invalid = Bun.spawn([executable], {
      env: { ...env, GOLDFINCH_PI_RESOURCES: resources },
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(await invalid.exited).not.toBe(0);
    expect(await new Response(invalid.stderr).text()).toContain(
      "Cannot locate Goldfinch's bundled Pi resources.",
    );
  }
}, 60_000);

