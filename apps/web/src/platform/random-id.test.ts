import { afterEach, expect, it, vi } from "vite-plus/test";
import { randomId } from "./random-id";

afterEach(() => vi.unstubAllGlobals());

it("creates valid upload identifiers without requiring a secure browser context", () => {
  const getRandomValues = vi.fn((bytes: Uint8Array) => {
    bytes.fill(0xff);
    return bytes;
  });
  vi.stubGlobal("crypto", { getRandomValues });
  expect(randomId()).toBe("ffffffff-ffff-4fff-bfff-ffffffffffff");
  expect(getRandomValues).toHaveBeenCalledOnce();
});
