import { expect, it, vi } from "vite-plus/test";
import { createLocalDraftWriter } from "./local-draft-writer";

it("saves each edit immediately and flushes the latest local draft", async () => {
  const save = vi.fn();
  const report = vi.fn();
  const writer = createLocalDraftWriter("", save, report);
  writer.update("first");
  writer.update("latest");
  await writer.flush();
  expect(save.mock.calls).toEqual([["first"], ["latest"]]);
  expect(report).toHaveBeenLastCalledWith({ status: "saved" });
});

it("reports storage failure, retains the latest text, and retries it", async () => {
  const save = vi.fn().mockImplementation(() => {
    throw new Error("Storage full");
  });
  const report = vi.fn();
  const writer = createLocalDraftWriter("", save, report);
  writer.update("first");
  writer.update("latest");
  expect(report.mock.calls).toEqual([[{ status: "failed", message: "Storage full" }]]);
  writer.retry();
  expect(report).toHaveBeenCalledTimes(2);
  await expect(writer.flush()).rejects.toThrow("Storage full");
  save.mockImplementation(() => {});
  writer.retry();
  await writer.flush();
  expect(save).toHaveBeenLastCalledWith("latest");
  expect(report).toHaveBeenLastCalledWith({ status: "saved" });
});
