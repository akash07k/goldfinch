import {
  type BackendControl,
  type ParentControl,
  validateBackendControl,
  validateParentControl,
} from "contracts";
import { encodeFrame, FrameDecoder } from "./frame";

export function encodeBackendControl(message: BackendControl): Uint8Array {
  const json = JSON.stringify(validateBackendControl(message));
  return encodeFrame(new TextEncoder().encode(json));
}

export async function* readParentControls(
  input: AsyncIterable<Uint8Array>,
): AsyncGenerator<ParentControl> {
  const frames = new FrameDecoder();
  const text = new TextDecoder("utf-8", { fatal: true });
  for await (const chunk of input) {
    for (const payload of frames.push(chunk)) {
      yield validateParentControl(JSON.parse(text.decode(payload)));
    }
  }
  frames.finish();
}
