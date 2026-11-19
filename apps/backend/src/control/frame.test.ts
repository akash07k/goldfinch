import { describe, expect, it } from "bun:test";
import { encodeFrame, FrameDecoder } from "./frame";

describe("control framing", () => {
  it("uses a big-endian byte length and supports split and combined frames", () => {
    const encoder = new TextEncoder();
    const first = encodeFrame(encoder.encode("é"));
    expect([...first]).toEqual([0, 0, 0, 2, 0xc3, 0xa9]);
    const second = encodeFrame(encoder.encode('{"type":"shutdown"}'));
    const combined = new Uint8Array([...first, ...second]);
    const decoder = new FrameDecoder();
    const frames = [
      ...decoder.push(combined.subarray(0, 2)),
      ...decoder.push(combined.subarray(2, 5)),
      ...decoder.push(combined.subarray(5)),
    ];
    expect(frames.map((frame) => new TextDecoder().decode(frame))).toEqual([
      "é",
      '{"type":"shutdown"}',
    ]);
    decoder.finish();
  });

  it("rejects empty, oversized and truncated frames", () => {
    expect(() => encodeFrame(new Uint8Array())).toThrow("Invalid control frame length");
    expect(() => encodeFrame(new Uint8Array(64 * 1024 + 1))).toThrow(
      "Invalid control frame length",
    );
    for (const header of [
      [0, 0, 0, 0],
      [0, 1, 0, 1],
    ]) {
      expect(() => new FrameDecoder().push(new Uint8Array(header))).toThrow(
        "Invalid control frame length",
      );
    }
    for (const incomplete of [
      [0, 0],
      [0, 0, 0, 2, 1],
    ]) {
      const decoder = new FrameDecoder();
      decoder.push(new Uint8Array(incomplete));
      expect(() => decoder.finish()).toThrow("Truncated control frame");
    }
    const maximum = new Uint8Array(64 * 1024);
    expect(new FrameDecoder().push(encodeFrame(maximum))[0]).toEqual(maximum);
  });
});
