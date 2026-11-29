// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vite-plus/test";
import { loadConnectionSettings, type ConnectionSettings } from "./connection-settings";
import { switchConnection } from "./switch-connection";

const local = { mode: "local" } as const;
const remote = { mode: "remote", endpoint: "https://work.example" } as const;
const settings: ConnectionSettings = {
  target: remote,
  connections: [{ name: "Work", endpoint: remote.endpoint }],
};

afterEach(() => {
  localStorage.removeItem("goldfinch.desktop.connection");
  localStorage.removeItem("goldfinch.browser.connection");
  vi.unstubAllGlobals();
});

it("prepares Local before saving and switching the desktop", async () => {
  const invoke = vi.fn(async (command: string) => {
    if (command.endsWith("prepare_local_backend")) {
      expect(localStorage.getItem("goldfinch.desktop.connection")).toBeNull();
    } else {
      expect(loadConnectionSettings("desktop", local).target).toEqual(local);
    }
  });
  vi.stubGlobal("window", { __TAURI__: { core: { invoke } } });
  await switchConnection("desktop", remote, settings, local);
  expect(invoke.mock.calls.map(([command]) => command)).toEqual([
    "plugin:desktop|prepare_local_backend",
    "plugin:desktop|select_connection",
  ]);
});

it("restores the prior choice if the desktop cannot switch", async () => {
  const invoke = vi.fn().mockRejectedValue(new Error("Cannot navigate"));
  vi.stubGlobal("window", { __TAURI__: { core: { invoke } } });
  await expect(switchConnection("desktop", local, settings, remote)).rejects.toThrow(
    "Cannot navigate",
  );
  expect(loadConnectionSettings("desktop", local)).toEqual({ target: local, connections: [] });
});

it("leaves the selected backend unchanged when Local fails to start", async () => {
  const invoke = vi.fn().mockRejectedValue(new Error("Cannot start"));
  vi.stubGlobal("window", { __TAURI__: { core: { invoke } } });
  await expect(switchConnection("desktop", remote, settings, local)).rejects.toThrow(
    "Cannot start",
  );
  expect(localStorage.getItem("goldfinch.desktop.connection")).toBeNull();
  expect(invoke).toHaveBeenCalledOnce();
});
