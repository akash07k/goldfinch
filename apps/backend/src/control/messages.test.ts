import { describe, expect, it } from "bun:test";
import { rejects } from "node:assert/strict";
import { encodeFrame } from "./frame";
import { encodeBackendControl, readParentControls } from "./messages";

const encode = (value: string) => encodeFrame(new TextEncoder().encode(value));

async function* chunks(...values: Uint8Array[]) {
  yield* values;
}

describe("framed native controls", () => {
  it("writes validated backend controls and reads fragmented and combined parent controls", async () => {
    const ready = encodeBackendControl({ type: "owner-held" });
    expect(new TextDecoder().decode(ready.subarray(4))).toBe('{"type":"owner-held"}');
    const bytes = new Uint8Array([
      ...encode('{"type":"shutdown"}'),
      ...encode('{"type":"shutdown"}'),
    ]);
    const messages = [];
    for await (const message of readParentControls(
      chunks(bytes.subarray(0, 3), bytes.subarray(3, 10), bytes.subarray(10)),
    )) {
      messages.push(message);
    }
    expect(messages).toEqual([{ type: "shutdown" }, { type: "shutdown" }]);
  });

  it("reports invalid JSON, UTF-8, known messages and truncated input", async () => {
    for (const bytes of [
      encode("{"),
      encode('{"type":"shutdown","extra":true}'),
      encodeFrame(new Uint8Array([0xff])),
      new Uint8Array([0, 0, 0, 5, 1]),
    ]) {
      const read = async () => {
        for await (const _message of readParentControls(chunks(bytes))) {
          throw new Error("Unexpected control");
        }
      };
      await rejects(read());
    }
  });
});
