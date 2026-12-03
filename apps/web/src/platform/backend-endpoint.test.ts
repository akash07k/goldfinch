import { afterEach, expect, it, vi } from "vite-plus/test";
import { subscribeFoundation } from "./foundation";
import { requestJson } from "./http";

afterEach(() => vi.unstubAllGlobals());

it("uses the embedded frontend's loopback endpoint for requests and events", async () => {
  vi.stubGlobal(
    "location",
    new URL("http://tauri.localhost/index.html?backend=http%3A%2F%2F127.0.0.1%3A4567"),
  );
  const fetch = vi.fn().mockResolvedValue(new Response("{}"));
  vi.stubGlobal("fetch", fetch);
  const eventSource = vi.fn().mockImplementation(function () {
    return { addEventListener: vi.fn(), close: vi.fn() };
  });
  vi.stubGlobal("EventSource", eventSource);
  await requestJson("/api/settings", "Failed");
  expect(fetch).toHaveBeenCalledWith("http://127.0.0.1:4567/api/settings", undefined);
  subscribeFoundation(vi.fn(), vi.fn(), vi.fn());
  expect(eventSource).toHaveBeenCalledWith("http://127.0.0.1:4567/api/events");
});

it.each([
  "http://tauri.localhost/index.html",
  "http://tauri.localhost/index.html?backend=http%3A%2F%2Fexample.test%3A4567",
  "http://tauri.localhost/index.html?backend=http%3A%2F%2F127.0.0.1%3A4567%2Fother",
  "http://tauri.localhost/index.html?backend=http%3A%2F%2F127.0.0.1%3A0",
  "http://tauri.localhost/index.html?backend=http%3A%2F%2F127.0.0.1%3A65536",
])("rejects a missing or invalid embedded endpoint", async (location) => {
  vi.stubGlobal("location", new URL(location));
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  await expect(requestJson("/api/settings", "Failed")).rejects.toThrow("backend endpoint");
  expect(fetch).not.toHaveBeenCalled();
});
