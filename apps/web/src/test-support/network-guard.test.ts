import { expect, it, vi } from "vite-plus/test";
import { reportBlockedRequests } from "./network-guard";

it("blocks browser transports even when their errors are caught", () => {
  expect(() => fetch("http://127.0.0.1:9931/v1")).toThrow(/Unexpected fetch/);
  expect(() => new EventSource("http://127.0.0.1:9931/events")).toThrow(/Unexpected EventSource/);
  expect(() => new XMLHttpRequest()).toThrow(/Unexpected XMLHttpRequest/);
  expect(() => new WebSocket("ws://127.0.0.1:9931")).toThrow(/Unexpected WebSocket/);
  expect(reportBlockedRequests).toThrow(
    /Unexpected fetch[\s\S]*Unexpected EventSource[\s\S]*Unexpected XMLHttpRequest[\s\S]*Unexpected WebSocket/,
  );
  expect(reportBlockedRequests).not.toThrow();
});

it("permits explicitly mocked requests and restores the guard", async () => {
  const mock = vi.fn().mockResolvedValue(new Response("fixture"));
  vi.stubGlobal("fetch", mock);
  try {
    expect(await (await fetch("/fixture")).text()).toBe("fixture");
    expect(mock).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
  }
  expect(() => fetch("http://127.0.0.1:9931/v1")).toThrow(/Unexpected fetch/);
  expect(reportBlockedRequests).toThrow(/Unexpected fetch/);
});

it("supplies read-only notification fixtures without allowing network writes", async () => {
  expect(await (await fetch("/api/notifications")).json()).toEqual({ entries: [] });
  expect(await (await fetch("/api/notifications/pending")).json()).toEqual([]);
  expect(await (await fetch("/api/notifications/status")).json()).toEqual({ writeFailures: 0 });
  expect(() => fetch("/api/notifications", { method: "POST" })).toThrow(/Unexpected fetch/);
  expect(reportBlockedRequests).toThrow(/Unexpected fetch/);
});

it("supplies update-check fixtures without permitting channel changes", async () => {
  expect(await (await fetch("/api/backend-updates")).json()).toEqual({
    target: "standalone",
    includePrerelease: false,
  });
  expect(await (await fetch("/api/backend-updates/check", { method: "POST" })).json()).toEqual({
    status: "none",
  });
  expect(() => fetch("/api/backend-updates/channel", { method: "POST" })).toThrow(
    /Unexpected fetch/,
  );
  expect(reportBlockedRequests).toThrow(/Unexpected fetch/);
});
