import { mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { eventReader } from "../test-support/streams";
import { testTempRoot } from "../test-support/temp";
import { createFoundationHandler as createHandler } from "./foundation";

const roots: string[] = [];

export function createFoundationHandler(
  getState: Parameters<typeof createHandler>[0],
  getAllowedOrigin: Parameters<typeof createHandler>[1],
  reportError: Parameters<typeof createHandler>[2],
  updateDebug: Parameters<typeof createHandler>[3],
) {
  const root = mkdtempSync(join(testTempRoot(), "goldfinch-foundation-test-"));
  roots.push(root);
  return createHandler(
    getState,
    getAllowedOrigin,
    reportError,
    updateDebug,
    root,
    async () => {
      throw new Error("Unexpected composer action");
    },
    async () => {
      throw new Error("Unexpected session roots action");
    },
    async () => {
      throw new Error("Unexpected navigation action");
    },
    async () => {
      throw new Error("Unexpected accessibility action");
    },
  );
}

export async function removeFoundationRoots() {
  for (const root of roots.splice(0)) await rm(root, { recursive: true });
}

export const unusedUpdate = async () => {
  throw new Error("Unexpected debug action");
};

export async function nextEvent(reader: Pick<ReadableStreamDefaultReader<Uint8Array>, "read">) {
  return eventReader(reader)();
}

export function postDebug(
  handler: ReturnType<typeof createFoundationHandler>,
  body: string,
  origin = "http://127.0.0.1:1234",
) {
  return handler.app.request("http://127.0.0.1:1234/api/settings/debug", {
    method: "POST",
    headers: { "content-type": "application/json", origin },
    body,
  });
}
