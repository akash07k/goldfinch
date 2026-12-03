// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vite-plus/test";
import html from "../../../desktop/src-tauri/bootstrap/bootstrap.html?raw";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
  delete (window as Window & { __TAURI__?: unknown }).__TAURI__;
  vi.resetModules();
});

it("settles the owned Local backend from the bootstrap and honors cancellation", async () => {
  vi.useFakeTimers();
  document.body.innerHTML = html.match(/<body>([\s\S]*)<\/body>/)?.[1] ?? "";
  const invoke = vi.fn(async (command: string) =>
    command === "bootstrap_snapshot" ? { phase: "starting" } : null,
  );
  Object.defineProperty(window, "__TAURI__", { configurable: true, value: { core: { invoke } } });
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({ token: "local-token" }))
    .mockResolvedValueOnce(Response.json({ ok: true }));
  vi.stubGlobal("fetch", fetch);
  // @ts-expect-error The native bootstrap is an independent script.
  await import("../../../desktop/src-tauri/bootstrap/startup.js");
  window.dispatchEvent(new CustomEvent("goldfinch:prepare-quit", { detail: "quit" }));
  await vi.waitFor(() =>
    expect(invoke).toHaveBeenCalledWith("bootstrap_draft_quit_reply", {
      requestId: "quit",
      error: null,
    }),
  );
  window.dispatchEvent(
    new CustomEvent("goldfinch:settle-quit", {
      detail: { id: "settle", localEndpoint: "http://127.0.0.1:1234" },
    }),
  );
  await vi.waitFor(() =>
    expect(invoke).toHaveBeenCalledWith("bootstrap_draft_quit_reply", {
      requestId: "settle",
      error: null,
    }),
  );
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    "http://127.0.0.1:1234/api/conversation/editor/quit-token",
    "http://127.0.0.1:1234/api/conversation/editor/finish-quit",
  ]);
  const body = fetch.mock.calls[1]?.[1]?.body;
  if (typeof body !== "string") throw new Error("Expected a JSON request body");
  expect(JSON.parse(body)).toEqual({ token: "local-token" });

  window.dispatchEvent(new CustomEvent("goldfinch:release-quit", { detail: "quit" }));
  window.dispatchEvent(new CustomEvent("goldfinch:prepare-quit", { detail: "invalid" }));
  window.dispatchEvent(
    new CustomEvent("goldfinch:settle-quit", {
      detail: { id: "invalid-settle", localEndpoint: "https://remote.example" },
    }),
  );
  await vi.waitFor(() =>
    expect(invoke).toHaveBeenCalledWith("bootstrap_draft_quit_reply", {
      requestId: "invalid-settle",
      error: "The Local backend endpoint is invalid.",
    }),
  );
  expect(fetch).toHaveBeenCalledTimes(2);

  window.dispatchEvent(new CustomEvent("goldfinch:release-quit", { detail: "invalid" }));
  window.dispatchEvent(new CustomEvent("goldfinch:prepare-quit", { detail: "cancel" }));
  let resolve!: (response: Response) => void;
  fetch.mockReturnValueOnce(new Promise((done) => (resolve = done)));
  window.dispatchEvent(
    new CustomEvent("goldfinch:settle-quit", {
      detail: { id: "canceled-settle", localEndpoint: "http://127.0.0.1:1234" },
    }),
  );
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
  window.dispatchEvent(new CustomEvent("goldfinch:release-quit", { detail: "cancel" }));
  resolve(Response.json({ token: "late-token" }));
  await Promise.resolve();
  await Promise.resolve();
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(invoke).not.toHaveBeenCalledWith(
    "bootstrap_draft_quit_reply",
    expect.objectContaining({ requestId: "canceled-settle" }),
  );
});
