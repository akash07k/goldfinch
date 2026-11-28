import { afterEach, expect, it, vi } from "vite-plus/test";
import { defaultSettings } from "contracts";
import { loadSoundThemes, saveAccessibility } from "./settings-api";

afterEach(() => vi.unstubAllGlobals());

it("saves an accessibility section and validates the returned settings", async () => {
  const fetch = vi.fn().mockResolvedValue(
    new Response(JSON.stringify({ ...defaultSettings, reading: { previewWordLimit: 80 } }), {
      status: 200,
    }),
  );
  vi.stubGlobal("fetch", fetch);
  const value = { previewWordLimit: 80 };
  expect((await saveAccessibility({ kind: "reading", value })).reading).toEqual(value);
  expect(fetch).toHaveBeenCalledWith(
    "/api/settings/accessibility",
    expect.objectContaining({ method: "POST", body: JSON.stringify({ kind: "reading", value }) }),
  );
});

it("reports discovery and malformed-response errors", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { message: "Sounds are inaccessible." } }), {
          status: 500,
        }),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ themes: [3] }), { status: 200 })),
  );
  await expect(loadSoundThemes()).rejects.toThrow("Sounds are inaccessible.");
  await expect(loadSoundThemes()).rejects.toThrow("Invalid sound themes");
});
