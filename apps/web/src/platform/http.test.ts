import { afterEach, expect, it, vi } from "vite-plus/test";
import {
  apiUrl,
  captureRequestOwner,
  requestJson,
  setRemoteController,
  setRemoteMode,
} from "./http";

afterEach(() => {
  setRemoteMode(false);
  vi.unstubAllGlobals();
});

it("sends remote requests only while a controller is active", async () => {
  setRemoteMode(true);
  const fetchMock = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({ ok: true }));
  vi.stubGlobal("fetch", fetchMock);
  await expect(requestJson("/api/action", "Failed", { method: "POST" })).rejects.toThrow(
    "not connected",
  );
  expect(fetchMock).not.toHaveBeenCalled();
  setRemoteController("controller-id");
  await expect(requestJson("/api/action", "Failed", { method: "POST" })).resolves.toEqual({
    ok: true,
  });
  const [, options] = fetchMock.mock.calls[0]!;
  expect(new Headers(options?.headers).get("x-goldfinch-controller")).toBe("controller-id");
  expect(options?.credentials).toBe("include");
  expect(fetchMock).toHaveBeenCalledOnce();
});

it("keeps an old request fenced after leaving and returning to the same backend", () => {
  setRemoteMode(false);
  const localOwner = captureRequestOwner();
  setRemoteMode(true);
  setRemoteController("remote");
  setRemoteMode(false);
  expect(localOwner()).toBe(false);
  expect(captureRequestOwner()()).toBe(true);
});

it("validates a remote desktop endpoint without weakening local endpoint rules", () => {
  vi.stubGlobal("location", {
    origin: "http://tauri.localhost",
    search: "?backend=https%3A%2F%2Fexample.test%2Fproxy",
  });

  expect(() => apiUrl("/api/events")).toThrow("missing or invalid");
  setRemoteMode(true);
  expect(apiUrl("/api/events")).toBe("https://example.test/proxy/api/events");
  vi.stubGlobal("location", {
    origin: "http://tauri.localhost",
    search: "?backend=https%3A%2F%2Fuser%3Apass%40example.test",
  });
  expect(() => apiUrl("/api/events")).toThrow("invalid");
});

it("targets the selected browser backend and reports invalid configuration", () => {
  vi.stubGlobal("location", { origin: "https://frontend.example", search: "" });
  setRemoteMode(true, "https://work.example");
  expect(apiUrl("/api/events")).toBe("https://work.example/api/events");
  setRemoteMode(true, new Error("Cannot read browser connections."));
  expect(() => apiUrl("/api/events")).toThrow("Cannot read browser connections.");
  setRemoteMode(true, "https://frontend.example");
  expect(apiUrl("/api/events")).toBe("/api/events");
});
