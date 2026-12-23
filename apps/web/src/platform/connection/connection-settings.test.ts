// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vite-plus/test";
import {
  browserConnectionTarget,
  loadConnectionSettings,
  saveConnectionSettings,
} from "./connection-settings";

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.removeItem("goldfinch.desktop.connection");
  localStorage.removeItem("goldfinch.browser.connection");
  sessionStorage.removeItem("goldfinch.browser.target");
});

it("keeps each browser tab on its selected backend after another tab switches", () => {
  const tabStorage = () => {
    const data = new Map<string, string>();
    return {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => data.set(key, value),
    };
  };
  const first = tabStorage();
  const second = tabStorage();
  vi.stubGlobal("sessionStorage", first);
  expect(browserConnectionTarget("https://frontend.example")).toBe("https://frontend.example");
  vi.stubGlobal("sessionStorage", second);
  expect(browserConnectionTarget("https://frontend.example")).toBe("https://frontend.example");
  vi.stubGlobal("sessionStorage", first);
  saveConnectionSettings("browser", {
    target: { mode: "remote", endpoint: "https://work.example" },
    connections: [{ name: "Work", endpoint: "https://work.example" }],
  });
  vi.stubGlobal("sessionStorage", second);
  expect(browserConnectionTarget("https://frontend.example")).toBe("https://frontend.example");
  expect(
    loadConnectionSettings("browser", { mode: "remote", endpoint: "https://frontend.example" })
      .connections,
  ).toEqual([{ name: "Work", endpoint: "https://work.example" }]);
  vi.stubGlobal("sessionStorage", first);
  expect(browserConnectionTarget("https://frontend.example")).toBe("https://work.example");
});

it("reports an invalid or unavailable tab-specific backend selection", () => {
  sessionStorage.setItem("goldfinch.browser.target", "{");
  expect(() => browserConnectionTarget("https://frontend.example")).toThrow("connection settings");
  vi.stubGlobal("sessionStorage", {
    getItem: () => {
      throw new Error("Session storage unavailable");
    },
  });
  expect(() => browserConnectionTarget("https://frontend.example")).toThrow(
    "Session storage unavailable",
  );
});

it("uses the selected browser backend without silently falling back", () => {
  expect(browserConnectionTarget("https://frontend.example")).toBe("https://frontend.example");
  saveConnectionSettings("browser", {
    target: { mode: "remote", endpoint: "https://work.example" },
    connections: [{ name: "Work", endpoint: "https://work.example" }],
  });
  expect(browserConnectionTarget("https://frontend.example")).toBe("https://work.example");
  saveConnectionSettings("browser", { target: { mode: "local" }, connections: [] });
  expect(() => browserConnectionTarget("https://frontend.example")).toThrow("must select");
});

it("remembers a validated backend choice and defaults to local", () => {
  const load = () => loadConnectionSettings("desktop", { mode: "local" }).target;
  expect(load()).toEqual({ mode: "local" });
  saveConnectionSettings("desktop", {
    target: { mode: "remote", endpoint: "https://example.test/proxy/" },
    connections: [],
  });
  expect(load()).toEqual({ mode: "remote", endpoint: "https://example.test/proxy" });
  saveConnectionSettings("desktop", { target: { mode: "local" }, connections: [] });
  expect(load()).toEqual({ mode: "local" });
});

it("reports invalid stored choices rather than starting a local backend", () => {
  localStorage.setItem("goldfinch.desktop.connection", "{");
  expect(() => loadConnectionSettings("desktop", { mode: "local" })).toThrow("connection settings");
  expect(() =>
    saveConnectionSettings("desktop", {
      target: { mode: "remote", endpoint: "https://user:pass@example.test" },
      connections: [],
    }),
  ).toThrow("credentials");
});

it("keeps browser and desktop connection lists separate and validates addresses", () => {
  const fallback = { mode: "remote" as const, endpoint: "https://home.example" };
  saveConnectionSettings("browser", {
    target: fallback,
    connections: [{ name: "Work", endpoint: "https://work.example" }],
  });
  expect(loadConnectionSettings("desktop", { mode: "local" }).connections).toEqual([]);
  expect(loadConnectionSettings("browser", fallback).connections).toEqual([
    { name: "Work", endpoint: "https://work.example" },
  ]);
  expect(() =>
    saveConnectionSettings("browser", {
      target: fallback,
      connections: [
        { name: "One", endpoint: "https://work.example" },
        { name: "Two", endpoint: "https://work.example/" },
      ],
    }),
  ).toThrow("unique");
  expect(() =>
    saveConnectionSettings("browser", {
      target: fallback,
      connections: [{ name: "Bad", endpoint: "https://user:pass@example.test" }],
    }),
  ).toThrow("credentials");
});
