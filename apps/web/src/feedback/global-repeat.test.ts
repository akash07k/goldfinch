// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vite-plus/test";
import { installGlobalRepeat } from "./global-repeat";

const barrier = vi.hoisted(() => vi.fn());
vi.mock("./foreground-history", () => ({ foregroundHistoryBarrier: barrier }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it("retries when native history changes while a repeat is being synchronized", async () => {
  const invoke = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  vi.stubGlobal("__TAURI__", { core: { invoke } });
  barrier
    .mockResolvedValueOnce({ document: "1", sequence: "2" })
    .mockResolvedValueOnce({ document: "1", sequence: "3" });
  const dispose = installGlobalRepeat();
  try {
    window.dispatchEvent(new CustomEvent("goldfinch:repeat-history", { detail: "7" }));
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(2));
    expect(invoke).toHaveBeenNthCalledWith(1, "plugin:desktop|feedback_repeat_reply", {
      request: "7",
      document: "1",
      sequence: "2",
    });
    expect(invoke).toHaveBeenNthCalledWith(2, "plugin:desktop|feedback_repeat_reply", {
      request: "7",
      document: "1",
      sequence: "3",
    });
  } finally {
    dispose();
  }
});

it("reports an incomplete history instead of requesting stale speech", async () => {
  const invoke = vi.fn().mockResolvedValue(true);
  vi.stubGlobal("__TAURI__", { core: { invoke } });
  barrier.mockRejectedValue(new Error("write interrupted"));
  const dispose = installGlobalRepeat();
  try {
    window.dispatchEvent(new CustomEvent("goldfinch:repeat-history", { detail: "8" }));
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledOnce());
    expect(invoke).toHaveBeenCalledWith("plugin:desktop|feedback_repeat_reply", {
      request: "8",
      document: null,
      sequence: null,
    });
  } finally {
    dispose();
  }
});
