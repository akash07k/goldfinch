import { afterEach, expect, it, vi } from "vite-plus/test";

type Event = { additionalData: unknown; getBuffer: () => ArrayBuffer };

function fixture(initial = 0n) {
  const buffer = new ArrayBuffer(8);
  const counter = new BigUint64Array(buffer);
  counter[0] = initial;
  let listener: ((event: Event) => void) | undefined;
  const releaseBuffer = vi.fn();
  const webview = {
    addEventListener: (_: string, handler: (event: Event) => void) => (listener = handler),
    removeEventListener: () => (listener = undefined),
    releaseBuffer,
  };
  const emit = (request: string, document = "7", value = buffer) =>
    listener?.({
      additionalData: { type: "goldfinch-feedback-sequence", request, document },
      getBuffer: () => value,
    });
  const invoke = vi.fn(async (_command: string, args: { request: string }) => {
    emit("stale-request", "6", new ArrayBuffer(8));
    emit(args.request);
  });
  vi.stubGlobal("window", { __TAURI__: { core: { invoke } }, chrome: { webview } });
  return { buffer, counter, emit, invoke, releaseBuffer };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.resetModules();
});

it("ignores an obsolete buffer and reserves exact 64-bit identifiers", async () => {
  const { counter, invoke, releaseBuffer } = fixture(9007199254740992n);
  const { initializeForegroundSequence, reserveForegroundSequence } =
    await import("./foreground-sequence");
  await initializeForegroundSequence();
  expect(invoke).toHaveBeenCalledOnce();
  expect(releaseBuffer).toHaveBeenCalledOnce();
  expect(reserveForegroundSequence()).toEqual({
    document: "7",
    sequence: "9007199254740993",
  });
  Atomics.add(counter, 0, 1n);
  expect(reserveForegroundSequence().sequence).toBe("9007199254740995");
});

it("reports exhaustion without wrapping", async () => {
  const { counter } = fixture(0xfffffffffffffffen);
  const { initializeForegroundSequence, reserveForegroundSequence } =
    await import("./foreground-sequence");
  await initializeForegroundSequence();
  expect(reserveForegroundSequence().sequence).toBe("18446744073709551615");
  expect(() => reserveForegroundSequence()).toThrow("Feedback sequence exhausted.");
  expect(counter[0]).toBe(0xffffffffffffffffn);
});

it("detects a detached buffer and obtains a fresh view on retry", async () => {
  const { buffer, invoke, emit } = fixture();
  const {
    initializeForegroundSequence,
    reserveForegroundSequence,
    foregroundSequenceSnapshot,
    onForegroundSequenceUnavailable,
  } = await import("./foreground-sequence");
  await initializeForegroundSequence();
  const report = vi.fn();
  const unsubscribe = onForegroundSequenceUnavailable(report);
  structuredClone(buffer, { transfer: [buffer] });
  expect(() => foregroundSequenceSnapshot()).toThrow("The feedback sequence was detached.");
  expect(report).toHaveBeenCalledOnce();
  invoke.mockImplementationOnce(async (_command, args) =>
    emit(args.request, "7", new ArrayBuffer(8)),
  );
  await initializeForegroundSequence();
  expect(reserveForegroundSequence()).toEqual({ document: "7", sequence: "1" });
  unsubscribe();
});

it("reports a missing buffer and permits a later retry", async () => {
  vi.useFakeTimers();
  const { invoke, emit } = fixture();
  invoke.mockImplementationOnce(async () => {});
  const { initializeForegroundSequence, reserveForegroundSequence } =
    await import("./foreground-sequence");
  const first = initializeForegroundSequence();
  const rejected = expect(first).rejects.toThrow("The feedback sequence request timed out.");
  await vi.advanceTimersByTimeAsync(5000);
  await rejected;
  invoke.mockImplementationOnce(async (_command, args) => emit(args.request));
  await initializeForegroundSequence();
  expect(reserveForegroundSequence()).toEqual({ document: "7", sequence: "1" });
});

it("times out and releases a buffer when the native request never completes", async () => {
  vi.useFakeTimers();
  const { invoke, emit, buffer, releaseBuffer } = fixture();
  invoke.mockImplementationOnce(async (_command, args) => {
    emit(args.request);
    await new Promise(() => {});
  });
  const { initializeForegroundSequence } = await import("./foreground-sequence");
  const first = initializeForegroundSequence();
  const rejected = expect(first).rejects.toThrow("The feedback sequence request timed out.");
  await vi.advanceTimersByTimeAsync(5000);
  await rejected;
  expect(releaseBuffer).toHaveBeenCalledWith(buffer);
});
