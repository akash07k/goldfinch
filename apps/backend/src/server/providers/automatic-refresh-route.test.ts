import { expect, it, mock } from "bun:test";
import { defaultSettings, validateSettings } from "contracts";
import { automaticRefreshRoute } from "./automatic-refresh-route";

it("saves the preference and cancels in-flight refreshes only when disabled", async () => {
  const cancel = mock(() => {});
  const publish = mock(() => {});
  const update = mock(async (enabled: boolean) => ({
    ...defaultSettings,
    providers: { automaticCatalogRefresh: enabled },
  }));
  const app = automaticRefreshRoute(update, cancel, publish, () => {});
  const post = (body: unknown) =>
    app.request("http://127.0.0.1/automatic-catalog-refresh", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  expect((await post({ enabled: "false" })).status).toBe(400);
  expect((await post({ enabled: false, other: true })).status).toBe(400);
  expect(cancel).not.toHaveBeenCalled();
  const off = await post({ enabled: false });
  expect(off.status).toBe(200);
  expect(validateSettings(await off.json()).providers?.automaticCatalogRefresh).toBe(false);
  expect(cancel).toHaveBeenCalledTimes(1);
  expect((await post({ enabled: true })).status).toBe(200);
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(publish).toHaveBeenCalledTimes(2);
});

it("does not cancel when saving the setting fails", async () => {
  const cancel = mock(() => {});
  const app = automaticRefreshRoute(
    async () => {
      throw new Error("Cannot save");
    },
    cancel,
    () => {},
    () => {},
  );
  const response = await app.request("http://127.0.0.1/automatic-catalog-refresh", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ enabled: false }),
  });
  expect(response.status).toBe(500);
  expect(cancel).not.toHaveBeenCalled();
});
