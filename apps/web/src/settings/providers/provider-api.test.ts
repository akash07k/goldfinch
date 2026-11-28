import { expect, it, vi } from "vite-plus/test";
import { requestJson } from "../../platform/http";
import { sendProviderAction } from "./provider-api";

vi.mock("../../platform/http", () => ({
  postJson: vi.fn((value: unknown) => ({ body: JSON.stringify(value) })),
  requestJson: vi.fn(),
}));

it.each(["complete", "queued"] as const)("returns the %s refresh result", async (refresh) => {
  vi.mocked(requestJson).mockResolvedValueOnce({ ok: true, refresh });
  await expect(sendProviderAction({ type: "refresh" })).resolves.toBe(refresh);
});

it("rejects a refresh response without a recognized result", async () => {
  vi.mocked(requestJson).mockResolvedValueOnce({ ok: true });
  await expect(sendProviderAction({ type: "refresh" })).rejects.toThrow(
    "Invalid provider refresh response.",
  );
});

it.each(["canceled", "complete", "failed"] as const)(
  "returns the actual %s cancellation outcome",
  async (status) => {
    const flow = { id: "flow", provider: "local", operation: "oauth", status, notices: [] };
    vi.mocked(requestJson).mockResolvedValueOnce({ ok: true, flow });
    await expect(
      sendProviderAction({ type: "cancel", id: "flow", waitForCompletion: true }),
    ).resolves.toEqual(flow);
  },
);

it.each(["working", "wrong-id", "missing"])(
  "rejects a %s cancellation outcome",
  async (invalid) => {
    const flow = {
      id: invalid === "wrong-id" ? "other" : "flow",
      provider: "local",
      operation: "oauth",
      status: invalid === "working" ? "working" : "canceled",
      notices: [],
    };
    vi.mocked(requestJson).mockResolvedValueOnce({
      ok: true,
      flow: invalid === "missing" ? null : flow,
    });
    await expect(
      sendProviderAction({ type: "cancel", id: "flow", waitForCompletion: true }),
    ).rejects.toThrow("Invalid provider cancellation outcome.");
  },
);
