import { expect, it } from "bun:test";
import { defaultLocalNetworkSettings, type LocalNetworkSettings } from "contracts";
import { createLocalNetwork } from "./local-network";

it("remembers changes, restores them, and reports a bind failure without claiming access", async () => {
  let saved: LocalNetworkSettings = { ...defaultLocalNetworkSettings };
  let starts = 0;
  let stops = 0;
  let fail = false;
  const statuses: { active: boolean; error?: string }[] = [];
  const manager = createLocalNetwork({
    settings: () => saved,
    save: async (value) => {
      saved = value;
    },
    enable: async () => {
      starts++;
      if (fail) throw new Error("Address in use");
    },
    disable: async () => {
      stops++;
    },
    addresses: () => ["http://192.0.2.1:4771"],
    connected: () => 2,
    onChange: (status) => statuses.push(status),
  });
  expect(manager.status()).toMatchObject({ active: false, preference: saved });
  await manager.update({ enabled: true, port: 4771 });
  expect(manager.status()).toMatchObject({
    active: true,
    urls: ["http://192.0.2.1:4771"],
    connected: 2,
  });
  expect(saved).toEqual({ enabled: true, port: 4771 });
  fail = true;
  const error = await manager.update({ enabled: true, port: 4772 }).then(
    () => null,
    (failure: unknown) => failure,
  );
  expect(error).toBeInstanceOf(Error);
  expect(manager.status()).toMatchObject({
    active: false,
    preference: { enabled: true, port: 4772 },
    error: "Address in use",
  });
  expect(stops).toBe(1);
  fail = false;
  await manager.restore();
  expect(starts).toBe(3);
  expect(manager.status()).toMatchObject({ active: true, preference: saved });
  await manager.update({ enabled: false, port: 4772 });
  expect(manager.status()).toMatchObject({ active: false, preference: saved, connected: 0 });
  expect(stops).toBe(2);
  expect(statuses).toEqual([
    { active: true },
    { active: false, error: "Address in use" },
    { active: true },
    { active: false },
  ]);
});

it("does not change network exposure when the preference cannot be saved", async () => {
  let starts = 0;
  const manager = createLocalNetwork({
    settings: () => defaultLocalNetworkSettings,
    save: async () => {
      throw new Error("Cannot save");
    },
    enable: async () => {
      starts++;
    },
    disable: async () => {},
    addresses: () => [],
    connected: () => 0,
  });
  const error = await manager.update({ enabled: true, port: 4771 }).then(
    () => null,
    (failure: unknown) => failure,
  );
  expect(error).toBeInstanceOf(Error);
  expect(starts).toBe(0);
  expect(manager.status()).toMatchObject({ active: false, error: "Cannot save" });
});

it("reports access as active if disabling fails", async () => {
  let saved: LocalNetworkSettings = { enabled: true, port: 4771 };
  const manager = createLocalNetwork({
    settings: () => saved,
    save: async (value) => {
      saved = value;
    },
    enable: async () => {},
    disable: async () => {
      throw new Error("Cannot stop listener");
    },
    addresses: () => [],
    connected: () => 1,
  });
  await manager.restore();
  const error = await manager.update({ enabled: false, port: 4771 }).then(
    () => null,
    (failure: unknown) => failure,
  );
  expect(error).toBeInstanceOf(Error);
  expect(manager.status()).toMatchObject({
    active: true,
    preference: { enabled: false, port: 4771 },
    error: "Cannot stop listener",
  });
});
