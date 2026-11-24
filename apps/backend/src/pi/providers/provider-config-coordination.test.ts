import { afterEach, expect, it, spyOn } from "bun:test";
import { rejects } from "node:assert/strict";
import { join } from "node:path";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { createProviderSetup } from "./provider-setup";
import { cleanupFixtures, fixture } from "../test-fixture";

afterEach(cleanupFixtures);

async function setup(settleDeviceId: () => Promise<void> = async () => {}) {
  const { agentDir } = await fixture(false);
  const runtime = await ModelRuntime.create({
    authPath: join(agentDir, "auth.json"),
    modelsPath: null,
    refreshOnCreate: false,
  });
  const refreshed: (string | undefined)[] = [];
  return {
    runtime,
    refreshed,
    setup: createProviderSetup(
      runtime,
      async (provider) => {
        refreshed.push(provider);
      },
      () => {},
      () => "00000000-0000-4000-8000-000000000001",
      settleDeviceId,
    ),
  };
}

async function waitFor<T>(read: () => T | undefined): Promise<T> {
  const end = Date.now() + 5000;
  while (Date.now() < end) {
    const result = read();
    if (result !== undefined) return result;
    await Bun.sleep(5);
  }
  throw new Error("Timed out waiting for provider setup");
}

it("blocks configuration edits until canceled authentication settles", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const f = await setup(() => gate);
  try {
    const id = f.setup.login("anthropic", "api_key");
    await waitFor(() => f.setup.snapshot()?.prompt);
    f.setup.cancel(id);
    await rejects(
      f.setup.editConfiguration("anthropic", async () => {}),
      {
        message: /already in progress/,
      },
    );
    release();
    await waitFor(() => (f.setup.snapshot()?.status === "canceled" ? true : undefined));
    let saved = false;
    await f.setup.editConfiguration("anthropic", async () => {
      saved = true;
    });
    expect(saved).toBe(true);
    expect(f.refreshed).toEqual(["anthropic"]);
  } finally {
    release();
    await f.setup.close();
  }
});

it("serializes saves against authentication, refresh, and other saves", async () => {
  const f = await setup();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  try {
    const pending = f.setup.editConfiguration("anthropic", () => gate);
    expect(() => f.setup.login("anthropic", "api_key")).toThrow("already in progress");
    await rejects(f.setup.refresh(), { message: /already in progress/ });
    await rejects(
      f.setup.editConfiguration("openai", async () => {}),
      {
        message: /already in progress/,
      },
    );
    release();
    await pending;
    expect(f.refreshed).toEqual(["anthropic"]);
  } finally {
    release();
    await f.setup.close();
  }
});

it("reports a completed save separately from a refresh failure", async () => {
  const f = await setup();
  const refresh = spyOn(f.runtime, "refresh").mockRejectedValue(new Error("fixture"));
  try {
    let saved = false;
    await rejects(
      f.setup.editConfiguration("anthropic", async () => {
        saved = true;
      }),
      { message: /configuration was saved, but model refresh failed/ },
    );
    expect(saved).toBe(true);
    expect(f.refreshed).toEqual(["anthropic"]);
  } finally {
    refresh.mockRestore();
    await f.setup.close();
  }
});
