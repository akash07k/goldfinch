// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vite-plus/test";
import { finishLocalEditorQuit } from "../../../desktop/src-tauri/bootstrap/local-editor-quit.js";

afterEach(() => vi.unstubAllGlobals());

it("finalizes only the owned loopback backend", async () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({ token: "token" }))
    .mockResolvedValueOnce(Response.json({ ok: true }));
  vi.stubGlobal("fetch", fetch);
  await finishLocalEditorQuit("http://127.0.0.1:1234", () => true);
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    "http://127.0.0.1:1234/api/conversation/editor/quit-token",
    "http://127.0.0.1:1234/api/conversation/editor/finish-quit",
  ]);
  const body = fetch.mock.calls[1]?.[1]?.body;
  if (typeof body !== "string") throw new Error("Expected a JSON request body");
  expect(JSON.parse(body)).toEqual({ token: "token" });
  await expect(finishLocalEditorQuit("https://remote.example", () => true)).rejects.toThrow(
    "Local backend endpoint is invalid",
  );
  expect(fetch).toHaveBeenCalledTimes(2);
});

it("does not finalize a canceled Quit when the token arrives late", async () => {
  let resolve!: (response: Response) => void;
  const fetch = vi.fn<typeof globalThis.fetch>().mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    }),
  );
  vi.stubGlobal("fetch", fetch);
  let active = true;
  const pending = finishLocalEditorQuit("http://127.0.0.1:1234", () => active);
  active = false;
  resolve(Response.json({ token: "token" }));
  await expect(pending).rejects.toThrow("Quit was canceled");
  expect(fetch).toHaveBeenCalledOnce();
});

it("reports backend failures and invalid completion responses", async () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(
      Response.json({ error: { message: "Pending editor update" } }, { status: 409 }),
    )
    .mockResolvedValueOnce(Response.json({ token: "token" }))
    .mockResolvedValueOnce(Response.json({}));
  vi.stubGlobal("fetch", fetch);
  await expect(finishLocalEditorQuit("http://127.0.0.1:1234", () => true)).rejects.toThrow(
    "Pending editor update",
  );
  await expect(finishLocalEditorQuit("http://127.0.0.1:1234", () => true)).rejects.toThrow(
    "Invalid conversation action result",
  );
});
