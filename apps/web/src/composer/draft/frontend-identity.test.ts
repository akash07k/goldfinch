import { expect, it, vi } from "vite-plus/test";
import { claimFrontendIdentity } from "./frontend-identity";
import { memoryStorage } from "../../test-support/memory-storage";

function locks() {
  const held = new Set<string>();
  return {
    isHeld: (name: string) => held.has(name),
    async request(
      name: string,
      _options: { ifAvailable: true },
      callback: (lock: Lock | null) => Promise<void>,
    ) {
      if (held.has(name)) return callback(null);
      held.add(name);
      try {
        await callback({ name, mode: "exclusive" });
      } finally {
        held.delete(name);
      }
    },
  };
}

it("keeps a frontend identity across reloads when its lock is available", async () => {
  const storage = memoryStorage();
  const manager = locks();
  const first = await claimFrontendIdentity(storage, manager, () => "first");
  expect(first).toMatchObject({ id: "first", restorable: true });
  first.release();
  await vi.waitFor(() => expect(manager.isHeld("goldfinch:frontend:first")).toBe(false));
  const next = await claimFrontendIdentity(storage, manager, () => "unexpected");
  expect(next.id).toBe("first");
  next.release();
});

it("does not reuse a copied session identity while another tab holds it", async () => {
  const manager = locks();
  const firstStorage = memoryStorage();
  const first = await claimFrontendIdentity(firstStorage, manager, () => "first");
  const copiedStorage = memoryStorage({ "goldfinch:frontend": "first" });
  const second = await claimFrontendIdentity(copiedStorage, manager, () => "second");
  expect(first.id).toBe("first");
  expect(second).toMatchObject({ id: "second", restorable: true });
  expect(copiedStorage.getItem("goldfinch:frontend")).toBe("second");
  first.release();
  second.release();
});

it("uses a fresh, recoverable identity without Web Locks", async () => {
  const storage = memoryStorage({ "goldfinch:frontend": "copied" });
  const first = await claimFrontendIdentity(storage, undefined, () => "first");
  const second = await claimFrontendIdentity(storage, undefined, () => "second");
  expect(first).toMatchObject({ id: "first", restorable: false });
  expect(second).toMatchObject({ id: "second", restorable: false });
  expect(storage.getItem("goldfinch:frontend")).toBe("copied");
});

it("reports identity storage and coordination failures without reusing an unsafe identity", async () => {
  const storage = memoryStorage();
  storage.getItem = () => {
    throw new Error("Storage blocked");
  };
  const unavailable = await claimFrontendIdentity(storage, locks(), () => "fresh");
  expect(unavailable).toMatchObject({
    id: "fresh",
    restorable: false,
    warning: expect.stringContaining("Storage blocked"),
  });

  const failedLocks = { request: () => Promise.reject(new Error("Locks unavailable")) };
  const failed = await claimFrontendIdentity(memoryStorage(), failedLocks, () => "fresh");
  expect(failed).toMatchObject({
    id: "fresh",
    restorable: false,
    warning: expect.stringContaining("Locks unavailable"),
  });
});

it("reports a failed identity save while retaining the acquired lock", async () => {
  const storage = memoryStorage();
  storage.setItem = () => {
    throw new Error("Storage full");
  };
  const identity = await claimFrontendIdentity(storage, locks(), () => "fresh");
  expect(identity).toMatchObject({
    id: "fresh",
    restorable: false,
    warning: expect.stringContaining("Storage full"),
  });
  identity.release();
});
