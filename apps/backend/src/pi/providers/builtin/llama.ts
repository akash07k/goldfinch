import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { InlineExtension, ModelRuntime } from "@earendil-works/pi-coding-agent";

type Provider = Parameters<ModelRuntime["registerNativeProvider"]>[0];

export type LlamaRouterModel = {
  id: string;
  status: { value: string; failed?: boolean; exit_code?: number };
};

export type LlamaClient = {
  list(options?: { signal?: AbortSignal }): Promise<LlamaRouterModel[]>;
  load(model: string, signal?: AbortSignal): Promise<void>;
  unload(model: string, signal?: AbortSignal): Promise<void>;
  unloadAndWait(model: string, signal?: AbortSignal): Promise<void>;
  loadAndWait(
    model: string,
    onProgress: (progress: { message: string; ratio?: number; detail?: string }) => void,
    signal?: AbortSignal,
  ): Promise<LlamaRouterModel>;
  downloadAndWait?(
    model: string,
    onProgress: (progress: { message: string; ratio?: number; detail?: string }) => void,
    signal?: AbortSignal,
  ): Promise<LlamaRouterModel[]>;
};

export type LlamaManagerClient = LlamaClient & Required<Pick<LlamaClient, "downloadAndWait">>;

export type HuggingFaceClient = {
  search(query: string, signal?: AbortSignal): Promise<{ id: string; downloads: number }[]>;
  details(
    id: string,
    signal?: AbortSignal,
  ): Promise<{
    id: string;
    gated: false | "auto" | "manual";
    quantizations: { name: string; size?: number }[];
  }>;
};

type LlamaClientConstructor = new (serverUrl: string, apiKey?: string) => LlamaManagerClient;
type HuggingFaceClientConstructor = new (token?: string, baseUrl?: string) => HuggingFaceClient;

function isLlamaClientConstructor(value: unknown): value is LlamaClientConstructor {
  if (typeof value !== "function") return false;
  const prototype: unknown = Reflect.get(value, "prototype");
  return (
    typeof prototype === "object" &&
    prototype !== null &&
    "list" in prototype &&
    typeof prototype.list === "function" &&
    "load" in prototype &&
    typeof prototype.load === "function" &&
    "unload" in prototype &&
    typeof prototype.unload === "function" &&
    "unloadAndWait" in prototype &&
    typeof prototype.unloadAndWait === "function" &&
    "loadAndWait" in prototype &&
    typeof prototype.loadAndWait === "function" &&
    "downloadAndWait" in prototype &&
    typeof prototype.downloadAndWait === "function"
  );
}

function isHuggingFaceClientConstructor(value: unknown): value is HuggingFaceClientConstructor {
  if (typeof value !== "function") return false;
  const prototype: unknown = Reflect.get(value, "prototype");
  return (
    typeof prototype === "object" &&
    prototype !== null &&
    "search" in prototype &&
    typeof prototype.search === "function" &&
    "details" in prototype &&
    typeof prototype.details === "function"
  );
}

export async function loadLlamaProvider(path: string): Promise<Provider> {
  try {
    const module = (await import(pathToFileURL(path).href)) as {
      createLlamaProvider: () => { provider: Provider };
    };
    const provider = module.createLlamaProvider().provider;
    if (!provider || provider.id !== "llama.cpp") throw new Error("Invalid llama.cpp provider");
    return provider;
  } catch (cause) {
    throw new Error(
      "Cannot load Pi's built-in llama.cpp provider. Check the packaged or installed Pi files and their compatibility with Goldfinch.",
      { cause },
    );
  }
}

export async function loadLlamaClient(path: string): Promise<LlamaClientConstructor> {
  try {
    const module: Record<string, unknown> = await import(pathToFileURL(path).href);
    if (!isLlamaClientConstructor(module.LlamaClient)) throw new Error("Invalid llama.cpp client");
    return module.LlamaClient;
  } catch (cause) {
    throw new Error(
      "Cannot load Pi's built-in llama.cpp client. Check the packaged or installed Pi files and their compatibility with Goldfinch.",
      { cause },
    );
  }
}

export async function loadHuggingFace(path: string) {
  try {
    const module: Record<string, unknown> = await import(pathToFileURL(path).href);
    if (
      !isHuggingFaceClientConstructor(module.HuggingFaceClient) ||
      typeof module.findHuggingFaceToken !== "function"
    )
      throw new Error("Invalid Hugging Face client");
    return {
      Client: module.HuggingFaceClient,
      findToken: module.findHuggingFaceToken as (
        env?: NodeJS.ProcessEnv,
      ) => Promise<string | undefined>,
    };
  } catch (cause) {
    throw new Error(
      "Cannot load Pi's built-in Hugging Face client. Check the packaged or installed Pi files and their compatibility with Goldfinch.",
      { cause },
    );
  }
}

function llamaModulePath(name: "provider" | "client" | "huggingface") {
  const compiled = ["$bunfs", "~BUN", "%7EBUN"].some((part) => import.meta.url.includes(part));
  if (compiled) {
    const resources = process.env.GOLDFINCH_PI_RESOURCES;
    if (!resources || !isAbsolute(resources)) {
      throw new Error("Cannot locate Goldfinch's bundled Pi resources.");
    }
    return join(resources, "llama-provider.js");
  }
  return join(
    dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"))),
    "extensions",
    "llama",
    `${name}.js`,
  );
}

export async function loadBundledLlamaProvider() {
  return loadLlamaProvider(llamaModulePath("provider"));
}

export async function loadBundledLlamaClient() {
  return loadLlamaClient(llamaModulePath("client"));
}

export async function loadBundledHuggingFace() {
  return loadHuggingFace(llamaModulePath("huggingface"));
}

export const llamaExtension: InlineExtension = {
  name: "llama.cpp",
  builtin: true,
  replaceable: true,
  async factory(pi) {
    pi.registerProvider(await loadBundledLlamaProvider());
  },
};
