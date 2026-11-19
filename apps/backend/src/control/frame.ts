const maxFrameSize = 64 * 1024;
const headerSize = 4;

export function encodeFrame(payload: Uint8Array): Uint8Array {
  if (payload.length === 0 || payload.length > maxFrameSize) {
    throw new Error("Invalid control frame length");
  }
  const frame = new Uint8Array(headerSize + payload.length);
  new DataView(frame.buffer).setUint32(0, payload.length);
  frame.set(payload, headerSize);
  return frame;
}

export class FrameDecoder {
  private readonly header = new Uint8Array(headerSize);
  private headerLength = 0;
  private payload: Uint8Array | undefined;
  private payloadLength = 0;

  push(chunk: Uint8Array): Uint8Array[] {
    const frames: Uint8Array[] = [];
    let offset = 0;
    while (offset < chunk.length) {
      if (!this.payload) {
        const count = Math.min(headerSize - this.headerLength, chunk.length - offset);
        this.header.set(chunk.subarray(offset, offset + count), this.headerLength);
        this.headerLength += count;
        offset += count;
        if (this.headerLength < headerSize) continue;

        const length = new DataView(this.header.buffer).getUint32(0);
        if (length === 0 || length > maxFrameSize) {
          throw new Error("Invalid control frame length");
        }
        this.payload = new Uint8Array(length);
        this.payloadLength = 0;
      }

      const count = Math.min(this.payload.length - this.payloadLength, chunk.length - offset);
      this.payload.set(chunk.subarray(offset, offset + count), this.payloadLength);
      this.payloadLength += count;
      offset += count;
      if (this.payloadLength === this.payload.length) {
        frames.push(this.payload);
        this.payload = undefined;
        this.headerLength = 0;
      }
    }
    return frames;
  }

  finish(): void {
    if (this.headerLength !== 0 || this.payload) {
      throw new Error("Truncated control frame");
    }
  }
}
