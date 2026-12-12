import { describe, expect, it } from "bun:test";
import { rejects } from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { testTempRoot } from "../../../test-support/temp";
import {
  loadBundledHuggingFace,
  loadBundledLlamaClient,
  loadHuggingFace,
  loadLlamaClient,
  loadLlamaProvider,
} from "./llama";

describe("Pi llama.cpp provider", () => {
  it.each([["missing-provider.js"], ["../../sessions/trust.ts"]])(
    "reports a missing or incompatible private provider module (%s)",
    async (path) => {
      await rejects(
        loadLlamaProvider(join(import.meta.dir, path)),
        /Cannot load Pi's built-in llama\.cpp provider/,
      );
    },
  );

  it("reports a missing or incompatible private client module", async () => {
    const root = await mkdtemp(join(testTempRoot(), "goldfinch-llama-client-test-"));
    try {
      const incompatible = join(root, "client.js");
      await writeFile(
        incompatible,
        "export class LlamaClient { list() {} load() {} unload() {} unloadAndWait() {} loadAndWait() {} }",
      );
      for (const path of [join(root, "missing.js"), incompatible]) {
        await rejects(loadLlamaClient(path), /Cannot load Pi's built-in llama\.cpp client/);
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("loads the client from the installed Pi package", async () => {
    const Client = await loadBundledLlamaClient();
    const client = new Client("http://127.0.0.1:9931");
    expect(typeof client.list).toBe("function");
    expect(typeof client.loadAndWait).toBe("function");
    expect(typeof client.downloadAndWait).toBe("function");
  });

  it("reports missing or incompatible private Hugging Face helpers", async () => {
    const root = await mkdtemp(join(testTempRoot(), "goldfinch-huggingface-test-"));
    try {
      const incompatible = join(root, "huggingface.js");
      await writeFile(incompatible, "export class HuggingFaceClient { search() {} details() {} }");
      for (const path of [join(root, "missing.js"), incompatible]) {
        await rejects(loadHuggingFace(path), /Cannot load Pi's built-in Hugging Face client/);
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("loads Pi's installed Hugging Face helpers", async () => {
    const { Client, findToken } = await loadBundledHuggingFace();
    const client = new Client();
    expect(typeof client.search).toBe("function");
    expect(typeof client.details).toBe("function");
    expect(await findToken({ HF_TOKEN: " fixture-token " })).toBe("fixture-token");
  });
});
