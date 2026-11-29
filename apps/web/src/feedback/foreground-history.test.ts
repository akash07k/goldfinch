import { afterEach, expect, it, vi } from "vite-plus/test";
import {
  foregroundHistoryBarrier,
  latestForeground,
  onHistoryError,
  rememberForeground,
} from "./foreground-history";

const sequence = vi.hoisted(() => ({ reserve: vi.fn(), snapshot: vi.fn() }));
vi.mock("./foreground-sequence", () => ({
  initializeForegroundSequence: vi.fn().mockResolvedValue(undefined),
  reserveForegroundSequence: sequence.reserve,
  foregroundSequenceSnapshot: sequence.snapshot,
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("orders foreground writes before reading shared native history", async () => {
  let release!: () => void;
  const firstWrite = new Promise<void>((resolve) => (release = resolve));
  const invoke = vi.fn(async (command: string) => {
    if (command.endsWith("feedback_remember_ordered")) {
      if (invoke.mock.calls.length === 1) await firstWrite;
      return;
    }
    return { message: "Native event", details: null };
  });
  sequence.reserve
    .mockReturnValueOnce({ document: "4", sequence: "9007199254740993" })
    .mockReturnValueOnce({ document: "4", sequence: "9007199254740994" });
  vi.stubGlobal("window", { __TAURI__: { core: { invoke } } });
  rememberForeground("First", { title: "Status", text: "Working" });
  rememberForeground("Second");
  expect(sequence.reserve).toHaveBeenCalledTimes(2);
  const latest = latestForeground();
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));
  release();
  await expect(latest).resolves.toEqual({ message: "Native event" });
  expect(invoke.mock.calls.map(([command]) => command)).toEqual([
    "plugin:desktop|feedback_remember_ordered",
    "plugin:desktop|feedback_remember_ordered",
    "plugin:desktop|feedback_latest",
  ]);
  expect(invoke).toHaveBeenNthCalledWith(1, "plugin:desktop|feedback_remember_ordered", {
    document: "4",
    sequence: "9007199254740993",
    message: "First",
    details: { title: "Status", text: "Working" },
  });
});

it("captures the sequence before waiting for outstanding writes", async () => {
  let release!: () => void;
  const write = new Promise<void>((resolve) => (release = resolve));
  const invoke = vi.fn(() => write);
  vi.stubGlobal("window", { __TAURI__: { core: { invoke } } });
  sequence.reserve.mockReturnValue({ document: "4", sequence: "2" });
  sequence.snapshot.mockReturnValue({ document: "4", sequence: "2" });
  rememberForeground("Pending");
  const barrier = foregroundHistoryBarrier();
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledOnce());
  sequence.snapshot.mockReturnValue({ document: "4", sequence: "3" });
  release();
  await expect(barrier).resolves.toEqual({ document: "4", sequence: "2" });
});

it("reports an uncertain history write instead of returning stale history", async () => {
  sequence.reserve.mockReturnValue({ document: "4", sequence: "1" });
  sequence.snapshot.mockReturnValue({ document: "4", sequence: "1" });
  const invoke = vi.fn().mockRejectedValueOnce(new Error("connection lost"));
  vi.stubGlobal("window", { __TAURI__: { core: { invoke } } });
  const report = vi.fn();
  const unsubscribe = onHistoryError(report);
  try {
    rememberForeground("Uncertain");
    await expect(latestForeground()).rejects.toThrow("connection lost");
    await expect(foregroundHistoryBarrier()).rejects.toThrow("connection lost");
    expect(report).toHaveBeenCalledWith("Announcement history unavailable: connection lost");
    invoke.mockResolvedValueOnce(undefined).mockResolvedValueOnce({
      message: "Recovered",
      details: { title: "Status", fields: [{ label: "Activity", value: "Working" }] },
    });

    rememberForeground("Recovered");
    await expect(latestForeground()).resolves.toEqual({
      message: "Recovered",
      details: { title: "Status", fields: [{ label: "Activity", value: "Working" }] },
    });
  } finally {
    unsubscribe();
  }
});

it("does not clear a newer reservation failure when an older write succeeds", async () => {
  let release!: () => void;
  const firstWrite = new Promise<void>((resolve) => (release = resolve));
  const invoke = vi.fn(async (_command: string): Promise<unknown> => firstWrite);
  vi.stubGlobal("window", { __TAURI__: { core: { invoke } } });
  sequence.reserve
    .mockReturnValueOnce({ document: "4", sequence: "1" })
    .mockImplementationOnce(() => {
      throw new Error("sequence exhausted");
    })
    .mockReturnValue({ document: "4", sequence: "2" });
  const report = vi.fn();
  const unsubscribe = onHistoryError(report);
  try {
    rememberForeground("First");
    rememberForeground("Cannot record");
    release();
    await expect(latestForeground()).rejects.toThrow("sequence exhausted");
    expect(report).toHaveBeenCalledWith("Announcement history unavailable: sequence exhausted");
    invoke.mockResolvedValueOnce(undefined).mockResolvedValueOnce({
      message: "Recovered",
      details: null,
    });
    rememberForeground("Recovered");
    await expect(latestForeground()).resolves.toEqual({ message: "Recovered" });
  } finally {
    unsubscribe();
  }
});
