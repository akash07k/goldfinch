import { afterEach, expect, it, vi } from "vite-plus/test";
import {
  changeSystemPrompt,
  loadEffectiveSystemPrompt,
  loadSystemPrompt,
} from "./system-prompt-api";

afterEach(() => vi.unstubAllGlobals());

it("validates prompt responses and sends scoped edits", async () => {
  const fetch = vi.fn().mockResolvedValueOnce(
    new Response(
      JSON.stringify({
        scope: "global",
        file: "replacement",
        path: "SYSTEM.md",
        revision: "rev",
        content: null,
        linked: false,
        activeTrusted: null,
      }),
    ),
  );
  vi.stubGlobal("fetch", fetch);
  expect((await loadSystemPrompt({ scope: "global", file: "replacement" })).content).toBeNull();
  fetch.mockResolvedValueOnce(new Response(JSON.stringify({ ok: true })));
  await changeSystemPrompt({
    action: "save",
    scope: "global",
    file: "replacement",
    revision: "rev",
    content: "",
  });

  expect(JSON.parse(fetch.mock.calls[1][1].body)).toMatchObject({
    action: "save",
    content: "",
  });

  fetch.mockResolvedValueOnce(new Response(JSON.stringify({ ok: false })));
  await expect(
    changeSystemPrompt({ action: "remove", scope: "global", file: "append", revision: "rev" }),
  ).rejects.toThrow("Cannot confirm");
});

it("binds effective-prompt reads to the requested conversation", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ sessionId: "one", text: "prompt", readAt: 1 }))
    .mockResolvedValueOnce(Response.json({ sessionId: "other", text: "prompt", readAt: 2 }));
  vi.stubGlobal("fetch", fetch);
  expect(await loadEffectiveSystemPrompt("one")).toEqual({
    sessionId: "one",
    text: "prompt",
    readAt: 1,
  });
  expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ sessionId: "one" });
  await expect(loadEffectiveSystemPrompt("one")).rejects.toThrow("conversation changed");
});
