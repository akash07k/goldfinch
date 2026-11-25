import { afterEach, expect, it, spyOn } from "bun:test";
import { ModelRuntime, ProjectTrustStore } from "@earendil-works/pi-coding-agent";
import { cleanupFixtures, fixture } from "../../pi/test-fixture";
import { loadSettings } from "../../settings/settings";
import { createFoundationHandler } from "../foundation";

afterEach(cleanupFixtures);

it("cancels the running session refresh after the persisted setting is turned off", async () => {
  const { root, cwd, agentDir, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  delete process.env.PI_OFFLINE;
  // oxlint-disable-next-line typescript/unbound-method -- The spy calls it with the original receiver.
  const original = ModelRuntime.prototype.refresh;
  const running = Promise.withResolvers<AbortSignal>();
  const refresh = spyOn(ModelRuntime.prototype, "refresh").mockImplementation(function (
    this: ModelRuntime,
    options,
  ) {
    const signal = options?.signal;
    if (!signal) return original.call(this, options);
    running.resolve(signal);
    return new Promise((resolve) => {
      signal.addEventListener("abort", () => resolve({ aborted: true, errors: new Map() }), {
        once: true,
      });
    });
  });
  const settings = await loadSettings(root);
  const unused = async () => {
    throw new Error("Unexpected settings action");
  };
  const handler = createFoundationHandler(
    () => ({ type: "foundation-state", appVersion: "1", settings: settings.settings }),
    () => "http://127.0.0.1:7777",
    () => {},
    unused,
    root,
    unused,
    unused,
    unused,
    unused,
    undefined,
    undefined,
    undefined,
    (enabled) =>
      settings.save({ ...settings.settings, providers: { automaticCatalogRefresh: enabled } }),
  );
  try {
    expect(await handler.conversation.open(manager)).toBe(true);
    const signal = await running.promise;
    const response = await handler.app.request(
      "http://127.0.0.1:7777/api/settings/automatic-catalog-refresh",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ enabled: false }),
      },
    );
    expect(response.status).toBe(200);
    expect((await loadSettings(root)).settings.providers?.automaticCatalogRefresh).toBe(false);
    expect(signal.aborted).toBe(true);
  } finally {
    await handler.close();
    refresh.mockRestore();
  }
});
