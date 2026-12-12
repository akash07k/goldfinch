import { afterEach, expect, it } from "bun:test";
import { rejects } from "node:assert/strict";
import { dlopen, FFIType, ptr } from "bun:ffi";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { copyFile, cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { validateBackendControl, validateConversationEvent } from "../../packages/contracts/src";
import { encodeFrame, FrameDecoder } from "../../apps/backend/src/control/frame";
import { inspectArtifact, inspectionBuildPaths } from "../release/inspect";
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
    },
  );
  try {
    const first = await backend.stdout.getReader().read();
    expect(new TextDecoder().decode(first.value)).toContain(`listening at ${endpoint}`);
    expect(await Bun.file(marker).text()).toBe("active");
    expect(await (await fetch(endpoint)).text()).toBe("compiled standalone frontend");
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

it("compiles the backend and loads the bundled llama provider and client", async () => {
  const output = await mkdtemp(join(tmpdir(), "goldfinch-compile-test-"));
  fixtures.push(output);
  const result = await compileBackend(resolve(import.meta.dir, "..", ".."), output);
  await inspectArtifact(output, inspectionBuildPaths());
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

it.skipIf(process.platform !== "win32")(
  "starts an isolated compiled Pi session",
  async () => {
    const output = await mkdtemp(join(tmpdir(), "goldfinch-compile-test-"));
    fixtures.push(output);
    const result = await compileBackend(resolve(import.meta.dir, "..", ".."), output);
    await mkdir(join(output, "pi"));
    await copyFile(result.llama, join(output, "pi", "llama-provider.js"));
    await exerciseCompiledSession(result, output);
  },
  60_000,
);

async function exerciseCompiledSession(
  compiled: Awaited<ReturnType<typeof compileBackend>>,
  output: string,
) {
  const projectParent = dirname(resolve(import.meta.dir, "..", ".."));
  for (let ancestor = projectParent; ; ancestor = dirname(ancestor)) {
    for (const name of ["AGENTS.override.md", "AGENTS.md", "CLAUDE.md", ".agents\\skills"]) {
      if (existsSync(join(ancestor, name))) {
        throw new Error(`Compiled session fixture would read outside context: ${ancestor}`);
      }
    }
    if (dirname(ancestor) === ancestor) break;
  }
  const root = await mkdtemp(join(projectParent, "goldfinch-compiled-session-"));
  fixtures.push(root);
  const project = join(root, "project");
  const agent = join(root, "home", "agent");
  const logs = join(root, "logs");
  const pi = join(output, "pi");
  const extension = join(project, ".pi", "extensions");
  const dependency = join(project, "node_modules", "compiled-fixture-dependency");
  for (const path of [
    agent,
    logs,
    extension,
    dependency,
    join(pi, "theme"),
    join(output, "photon"),
  ]) {
    await mkdir(path, { recursive: true });
  }
  await copyFile(join(compiled.piDirectory, "package.json"), join(pi, "package.json"));
  await copyFile(join(compiled.piDirectory, "CHANGELOG.md"), join(pi, "CHANGELOG.md"));
  await cp(join(compiled.piDirectory, "dist", "core", "export-html"), join(pi, "export-html"), {
    recursive: true,
  });
  for (const name of ["dark.json", "light.json"]) {
    await copyFile(
      join(compiled.piDirectory, "dist", "modes", "interactive", "theme", name),
      join(pi, "theme", name),
    );
  }
  await copyFile(compiled.photon, join(output, "photon", "photon_rs_bg.wasm"));
  await writeFile(
    join(dependency, "package.json"),
    JSON.stringify({ type: "module", exports: "./index.js" }),
  );
  await writeFile(join(dependency, "index.js"), 'export const value = "fixture dependency";');
  const marker = join(root, "extension-started");
  await writeFile(
    join(extension, "fixture.ts"),
    `import { value } from "compiled-fixture-dependency";
     import { createEventBus } from "@earendil-works/pi-coding-agent";
     import { writeFileSync } from "node:fs";
     export default (pi) => {
       if (value !== "fixture dependency" || !createEventBus()) throw new Error("Missing extension API");
       pi.on("session_start", () => writeFileSync(${JSON.stringify(marker)}, "started"));
     };`,
  );
  let requests = 0;
  const provider = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (
        new URL(request.url).pathname !== "/v1/chat/completions" ||
        !(await request.text()).includes("Synthetic user prompt")
      ) {
        return new Response("Unexpected fixture request", { status: 400 });
      }
      requests++;
      const chunk = { id: "fixture", object: "chat.completion.chunk", created: 1, model: "local" };
      const events = [
        {
          ...chunk,
          choices: [
            {
              index: 0,
              delta: { role: "assistant", content: "Synthetic answer" },
              finish_reason: null,
            },
          ],
        },
        { ...chunk, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
      ];
      return new Response(
        events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("") + "data: [DONE]\n\n",
        {
          headers: { "content-type": "text/event-stream" },
        },
      );
    },
  });
  const url = `http://127.0.0.1:${provider.port}`;
  const guard = join(root, "network-guard.js");
  const guardMarker = join(root, "network-guard-active");
  await writeFile(
    guard,
    `const originalFetch = globalThis.fetch;
const allowed = process.env.GOLDFINCH_TEST_PROVIDER_ORIGIN;
const check = (input) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.origin !== allowed) throw new Error("Compiled fixture blocked network access");
};
globalThis.fetch = Object.assign(
  (input, init) => { check(input); return originalFetch(input, { ...init, redirect: "error" }); },
  { preconnect: (...args) => { check(args[0]); return originalFetch.preconnect(...args); } },
);
for (const call of [
  () => globalThis.fetch("https://fixture-denied.invalid"),
  () => globalThis.fetch.preconnect("https://fixture-denied.invalid"),
]) {
  let blocked = false;
  try { call(); } catch (error) { blocked = error.message === "Compiled fixture blocked network access"; }
  if (!blocked) throw new Error("Compiled fixture network guard failed");
}
require("node:fs").writeFileSync(${JSON.stringify(guardMarker)}, "active");`,
  );
  await writeFile(
    join(agent, "auth.json"),
    JSON.stringify({
      "llama.cpp": { type: "api_key", key: "fixture-key", env: { LLAMA_BASE_URL: url } },
    }),
  );
  await writeFile(
    join(agent, "settings.json"),
    JSON.stringify({
      defaultProvider: "llama.cpp",
      defaultModel: "local",
    }),
  );
  await writeFile(
    join(agent, "models-store.json"),
    JSON.stringify({
      "llama.cpp": {
        models: [
          {
            id: "local",
            name: "Local model",
            api: "openai-completions",
            provider: "llama.cpp",
            baseUrl: `${url}/v1`,
            reasoning: false,
            input: ["text"],
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            contextWindow: 8192,
            maxTokens: 1024,
          },
        ],
      },
    }),
  );
  const kernel = dlopen("kernel32.dll", {
    CreateMutexW: { args: [FFIType.ptr, FFIType.i32, FFIType.ptr], returns: FFIType.ptr },
    CloseHandle: { args: [FFIType.ptr], returns: FFIType.i32 },
  });
  const ownerName = `Local\\goldfinch-compiled-session-${crypto.randomUUID()}`;
  const wide = new Uint16Array(ownerName.length + 1);
  for (let index = 0; index < ownerName.length; index++) wide[index] = ownerName.charCodeAt(index);
  const owner = kernel.symbols.CreateMutexW(null, 0, ptr(wide));
  if (!owner) throw new Error("Cannot create compiled session owner");
  const pipe = `\\\\.\\pipe\\goldfinch-compiled-session-${crypto.randomUUID()}`;
  const server = createServer();
  const connected = Promise.withResolvers<Socket>();
  server.once("connection", (socket) => connected.resolve(socket));
  server.listen(pipe);
  await once(server, "listening");
  const deadline = AbortSignal.timeout(30_000);
  const child = Bun.spawn([compiled.backend, ownerName, pipe], {
    cwd: root,
    env: {
      SYSTEMROOT: process.env.SYSTEMROOT,
      PATH: process.env.PATH,
      TEMP: root,
      TMP: root,
      HOME: join(root, "home"),
      USERPROFILE: join(root, "home"),
      APPDATA: join(root, "home", "AppData", "Roaming"),
      LOCALAPPDATA: join(root, "home", "AppData", "Local"),
      PI_CODING_AGENT_DIR: agent,
      PI_OFFLINE: "1",
      PI_PACKAGE_DIR: pi,
      GOLDFINCH_PI_RESOURCES: pi,
      GOLDFINCH_TEST_PROVIDER_ORIGIN: url,
      BUN_OPTIONS: `--require=${guard}`,
    },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  let peer: Socket | undefined;
  let reader:
    | {
        read(): Promise<{ done: boolean; value?: Uint8Array }>;
        cancel(): Promise<void>;
      }
    | undefined;
  let exit: number | undefined;
  let stderr = "";
  const abortControl = () => peer?.destroy();
  deadline.addEventListener("abort", abortControl);
  try {
    peer = await Promise.race([
      connected.promise,
      child.exited.then((code) => {
        throw new Error(`Compiled backend exited early: ${code}`);
      }),
      new Promise<never>((_, reject) =>
        deadline.addEventListener("abort", () => reject(deadline.reason)),
      ),
    ]);
    async function* controls(socket: Socket) {
      const decoder = new FrameDecoder();
      for await (const chunk of socket.iterator({ destroyOnReturn: false })) {
        for (const payload of decoder.push(chunk))
          yield JSON.parse(new TextDecoder().decode(payload));
      }
    }
    const control = controls(peer);
    expect(await Bun.file(guardMarker).text()).toBe("active");
    expect((await control.next()).value).toEqual({ type: "owner-held" });
    await child.stdin.write(
      encodeFrame(
        new TextEncoder().encode(
          JSON.stringify({
            type: "start",
            dataRoot: join(root, "data"),
            runDirectory: logs,
            runId: "test-run",
            soundsDirectory: join(root, "sounds"),
            appVersion: "0.1.0",
          }),
        ),
      ),
    );
    expect((await control.next()).value).toEqual({ type: "log-level", debug: false });
    const ready = validateBackendControl((await control.next()).value);
    if (ready.type !== "ready") throw new Error(`Backend startup failed: ${JSON.stringify(ready)}`);
    const endpoint = ready.endpoint;
    reader = (await fetch(`${endpoint}/api/events`, { signal: deadline })).body!.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    async function next() {
      while (!buffer.includes("\n\n")) {
        const read = await reader!.read();
        if (read.done) throw new Error("Compiled session event stream ended");
        buffer += decoder.decode(read.value, { stream: true });
      }
      const split = buffer.indexOf("\n\n");
      const frame = buffer.slice(0, split);
      buffer = buffer.slice(split + 2);
      const line = frame.split("\n").find((value) => value.startsWith("data: "));
      if (!line) throw new Error("Missing compiled session event data");
      return JSON.parse(line.slice(6)) as unknown;
    }
    async function post(path: string, value: unknown, status: number) {
      const response = await fetch(`${endpoint}/api/conversation/${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(value),
        signal: deadline,
      });
      expect({ status: response.status, error: response.ok ? "" : await response.text() }).toEqual({
        status,
        error: "",
      });
    }
    await post("open", { cwd: project }, 202);
    let sessionId = "";
    while (!sessionId) {
      const raw = await next();
      if (
        typeof raw !== "object" ||
        raw === null ||
        !("type" in raw) ||
        raw.type !== "conversation-state"
      )
        continue;
      const event = validateConversationEvent(raw);
      if (event.type !== "conversation-state" || !event.session) continue;
      const session = event.session;
      const trust = session.inputs.find((input) => input.method === "project-trust");
      if (trust)
        await post("input", { sessionId: trust.sessionId, id: trust.id, value: true }, 200);
      if (session.status === "failed") throw new Error(JSON.stringify(session.diagnostics));
      if (session.status === "ready") sessionId = session.sessionId;
    }
    expect(await Bun.file(marker).text()).toBe("started");
    const notes = await fetch(`${endpoint}/api/conversation/changelog`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId }),
      signal: deadline,
    });
    expect(notes.status).toBe(200);
    expect(await notes.json()).toMatchObject({
      sessionId,
      text: expect.stringContaining("## [1.8.0]"),
    });
    await post("prompt", { sessionId, text: "Synthetic user prompt" }, 202);
    while (true) {
      const raw = await next();
      if (
        typeof raw !== "object" ||
        raw === null ||
        !("type" in raw) ||
        raw.type !== "conversation-state"
      )
        continue;
      const event = validateConversationEvent(raw);
      if (
        event.type !== "conversation-state" ||
        !event.session?.responseOutcome ||
        !event.session.idle
      )
        continue;
      expect(event.session.responseOutcome.status).toBe("finished");
      expect(JSON.stringify(event.session.entries)).toContain("Synthetic answer");
      break;
    }
    expect(requests).toBe(1);
    const exportPath = join(root, "compiled-export.html");
    await post("export", { sessionId, path: exportPath, format: "html", overwrite: false }, 200);
    const html = await readFile(exportPath, "utf8");
    const encoded = html.match(
      /<script id="session-data" type="application\/json">([^<]+)<\/script>/,
    )?.[1];
    expect(encoded).toBeDefined();
    expect(Buffer.from(encoded!, "base64").toString("utf8")).toContain("Synthetic answer");
    expect(html).toContain("$${totalCost.toFixed(3)}");
  } finally {
    deadline.removeEventListener("abort", abortControl);
    await reader?.cancel();
    await child.stdin.end();
    exit = await Promise.race([child.exited, Bun.sleep(5_000).then(() => undefined)]);
    if (exit === undefined) {
      child.kill();
      await child.exited;
    }
    peer?.destroy();
    server.close();
    kernel.symbols.CloseHandle(owner);
    kernel.close();
    await provider.stop(true);
    stderr = await new Response(child.stderr).text();
  }
  expect(exit).toBe(0);
  expect(stderr).toBe("");
}
