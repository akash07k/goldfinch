import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export async function compileBackend(
  root: string,
  output: string,
  mode: "desktop" | "standalone" = "desktop",
  target?: "linux-x64",
) {
  if (target && mode !== "standalone") {
    throw new Error("A Linux target is supported only for standalone builds.");
  }
  const backendEntry = join(
    root,
    "apps",
    "backend",
    "src",
    mode === "standalone" ? "standalone.ts" : "main.ts",
  );
  let piEntry: string;
  try {
    piEntry = Bun.resolveSync("@earendil-works/pi-coding-agent", backendEntry);
  } catch (cause) {
    throw new Error(
      "Cannot resolve the installed Pi package. Run the frozen-lockfile workspace setup and retry.",
      { cause },
    );
  }
  const piDist = dirname(piEntry);
  const piDirectory = dirname(piDist);
  const piSetup = join(piDist, "bun", "runtime-setup.js");
  const resolvePi = (name: string) => {
    try {
      return Bun.resolveSync(name, piSetup);
    } catch (cause) {
      throw new Error(
        `Cannot resolve ${name} from the installed Pi package. Run the frozen-lockfile workspace setup and retry.`,
        { cause },
      );
    }
  };
  const photonModule = resolvePi("@silvia-odwyer/photon-node");
  const importPath = (path: string) => JSON.stringify(path);
  const temporary = await mkdtemp(join(tmpdir(), "goldfinch-backend-compile-"));
  const backend = join(
    output,
    mode === "desktop"
      ? "backend.exe"
      : `goldfinch-backend${!target && process.platform === "win32" ? ".exe" : ""}`,
  );
  const llama = join(output, "llama-provider.js");
  try {
    await mkdir(output, { recursive: true });
    const entry = join(temporary, "main.ts");
    const codemodeWorker = join(temporary, "src", "extensions", "codemode", "worker.ts");
    const imageWorker = join(temporary, "src", "utils", "image-resize-worker.ts");
    await mkdir(dirname(codemodeWorker), { recursive: true });
    await mkdir(dirname(imageWorker), { recursive: true });
    await writeFile(
      entry,
      [
        ...(mode === "standalone"
          ? [
              'import { dirname, join } from "node:path";',
              'process.env.GOLDFINCH_PI_RESOURCES = join(dirname(process.execPath), "pi");',
              "if (!process.env.PI_PACKAGE_DIR) process.env.PI_PACKAGE_DIR = process.env.GOLDFINCH_PI_RESOURCES;",
            ]
          : []),
        `import { bedrockProviderModule } from ${importPath(resolvePi("@earendil-works/pi-ai/bedrock-provider"))};`,
        `import { registerBunOAuthFlows } from ${importPath(resolvePi("@earendil-works/pi-ai/bun-oauth"))};`,
        `import { setBedrockProviderModule } from ${importPath(resolvePi("@earendil-works/pi-ai/compat"))};`,
        `import quickjs from ${importPath(resolvePi("quickjs-wasi/quickjs.wasm"))} with { type: "file" };`,
        `import { setEmbeddedQuickJSWasmPath } from ${importPath(join(piDist, "config.js"))};`,
        `import { exportFromFile } from ${importPath(join(piDist, "core", "export-html", "index.js"))};`,
        `import { setBundledHtmlExporter } from ${importPath(join(root, "apps", "backend", "src", "pi", "conversation", "transfer", "html-exporter.ts"))};`,
        "registerBunOAuthFlows();",
        "setBedrockProviderModule(bedrockProviderModule);",
        "setEmbeddedQuickJSWasmPath(quickjs);",
        "setBundledHtmlExporter(exportFromFile);",
        `await import(${importPath(backendEntry)});`,
      ].join("\n"),
    );
    await writeFile(
      codemodeWorker,
      `import ${importPath(join(piDist, "extensions", "codemode", "worker.js"))};\n`,
    );
    await writeFile(
      imageWorker,
      `import ${importPath(join(piDist, "utils", "image-resize-worker.js"))};\n`,
    );

    const llamaEntry = join(temporary, "llama-provider.ts");
    await writeFile(
      llamaEntry,
      [
        `export { createLlamaProvider } from ${importPath(join(piDist, "extensions", "llama", "provider.js"))};`,
        `export { LlamaClient } from ${importPath(join(piDist, "extensions", "llama", "client.js"))};`,
        `export { HuggingFaceClient, findHuggingFaceToken } from ${importPath(join(piDist, "extensions", "llama", "huggingface.js"))};`,
      ].join("\n"),
    );
    const providerBuild = await Bun.build({
      entrypoints: [llamaEntry],
      outdir: output,
      naming: "llama-provider.js",
      target: "bun",
      minify: { whitespace: true, syntax: false, identifiers: false },
    });
    if (!providerBuild.success) {
      throw new AggregateError(providerBuild.logs, "Cannot bundle Pi's llama.cpp provider");
    }

    const executableBuild = await Bun.build({
      entrypoints: [entry, codemodeWorker, imageWorker],
      target: "bun",
      minify: { whitespace: true, syntax: false, identifiers: false },
      define: { PI_BUNDLED_NODE: "true" },
      // Bun otherwise embeds Photon's build-machine directory in compiled binaries.
      plugins: [
        {
          name: "packaged-photon",
          setup(builder) {
            builder.onLoad({ filter: /photon_rs\.js$/ }, async ({ path }) => {
              if (path !== photonModule) return;
              const source = await Bun.file(path).text();
              const original = "require('path').join(__dirname, 'photon_rs_bg.wasm')";
              if (source.split(original).length !== 2) {
                throw new Error("Cannot locate the Photon WASM path in the installed package.");
              }
              return {
                contents: source.replace(
                  original,
                  "require('path').join(require('path').dirname(process.execPath), 'photon', 'photon_rs_bg.wasm')",
                ),
                loader: "js",
              };
            });
          },
        },
      ],
      compile: {
        outfile: backend,
        ...(target ? { target: "bun-linux-x64" as const } : { executablePath: process.execPath }),
        execArgv: ["--no-install"],
      },
    });
    if (!executableBuild.success) {
      throw new AggregateError(executableBuild.logs, "Cannot compile the portable backend");
    }
    return {
      backend,
      llama,
      piDirectory,
      photon: join(dirname(photonModule), "photon_rs_bg.wasm"),
    };
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}
