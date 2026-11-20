import { expect, it } from "bun:test";
import { validateLlamaRecoveryState } from "contracts";
import type { LlamaClient, LlamaRouterModel } from "./builtin/llama";
import { createLlamaRecovery } from "./llama-recovery";

function harness(waitFor?: "unload" | "load" | "restore") {
  const statuses = new Map([
    ["old", "loaded"],
    ["other", "sleeping"],
    ["new", "unloaded"],
  ]);
  const actions: string[] = [];
  let failTarget = false;
  let failRestore = false;
  let pending = Promise.resolve();
  let busy = false;
  let refreshes = 0;
  const entered = Promise.withResolvers<void>();
  const model = (id: string): LlamaRouterModel => ({
    id,
    status: { value: statuses.get(id) ?? "unknown" },
  });
  const client: LlamaClient = {
    list: async () => [...statuses.keys()].map(model),
    load: async () => {},
    unload: async (id) => {
      actions.push(`cancel ${id}`);
    },
    unloadAndWait: async (id) => {
      actions.push(`unload ${id}`);
      if (waitFor === "unload") {
        entered.resolve();
        await new Promise<void>(() => {});
      }
      statuses.set(id, "unloaded");
    },
    loadAndWait: async (id) => {
      actions.push(`load ${id}`);
      if ((waitFor === "load" && id === "new") || (waitFor === "restore" && id === "old")) {
        entered.resolve();
        await new Promise<void>(() => {});
      }
      if ((id === "new" && failTarget) || (id === "old" && failRestore))
        throw new Error("fixture failure");
      statuses.set(id, "loaded");
      return model(id);
    },
  };
  const recovery = createLlamaRecovery({
    connect: async () => ({
      client,
      endpoint: "fixture",
      router: "http://127.0.0.1:1234",
    }),
    connectHuggingFace: async () => {
      throw new Error("Unexpected Hugging Face request");
    },
    refresh: async () => {
      refreshes++;
    },
    run(operation) {
      if (busy) throw new Error("Provider operation in progress");
      busy = true;
      pending = Promise.resolve()
        .then(operation)
        .finally(() => {
          busy = false;
        });
    },
  });
  return {
    recovery,
    statuses,
    actions,
    entered: entered.promise,
    settled: () => pending,
    refreshes: () => refreshes,
    failTarget: () => (failTarget = true),
    failRestore: () => (failRestore = true),
    async list() {
      recovery.start({ type: "list" });
      await pending;
    },
  };
}

it("requires a choice when other models are loaded and keeps them when requested", async () => {
  const h = harness();
  await h.list();
  h.recovery.start({ type: "load", modelId: "new" });
  await h.settled();
  expect(h.recovery.snapshot().message).toContain("Choose whether");
  expect(h.actions).toEqual([]);
  await h.list();
  h.recovery.start({ type: "load", modelId: "new", mode: "keep", loadedModels: ["old", "other"] });
  await h.settled();
  expect(h.actions).toEqual(["load new"]);
  expect(h.recovery.snapshot().status).toBe("complete");
});

it.each(["unload", "load"] as const)(
  "cancels replacement during %s without automatically restoring models",
  async (phase) => {
    const h = harness(phase);
    await h.list();
    h.recovery.start({
      type: "load",
      modelId: "new",
      mode: "replace",
      loadedModels: ["old", "other"],
    });
    await h.entered;
    const operationId = h.recovery.snapshot().operationId;
    if (!operationId) throw new Error("Missing operation ID");
    h.recovery.start({ type: "cancel", operationId });
    await h.settled();
    expect(h.recovery.snapshot()).toMatchObject({
      status: "uncertain",
      restoreModels: phase === "unload" ? ["old"] : ["old", "other"],
    });
    expect(h.actions).toEqual(
      phase === "unload"
        ? ["unload old"]
        : ["unload old", "unload other", "load new", "cancel new"],
    );
    expect(h.actions).not.toContain("load old");
  },
);

it("rejects a stale loaded-model choice before sending mutations", async () => {
  const h = harness();
  await h.list();
  h.statuses.set("other", "unloaded");
  h.recovery.start({
    type: "load",
    modelId: "new",
    mode: "replace",
    loadedModels: ["old", "other"],
  });
  await h.settled();
  expect(h.recovery.snapshot().message).toContain("models changed");
  expect(h.actions).toEqual([]);
});

it("offers explicit restoration after a replacement fails", async () => {
  const h = harness();
  h.failTarget();
  await h.list();
  h.recovery.start({
    type: "load",
    modelId: "new",
    mode: "replace",
    loadedModels: ["old", "other"],
  });
  await h.settled();
  expect(h.actions).toEqual(["unload old", "unload other", "load new"]);
  expect(validateLlamaRecoveryState(h.recovery.snapshot())).toMatchObject({
    status: "uncertain",
    restoreModels: ["old", "other"],
  });
  expect(h.refreshes()).toBe(2);
  expect(() => h.recovery.start({ type: "restore", modelIds: ["old", "other"] })).toThrow(
    /check the router/i,
  );
  await h.list();
  expect(h.actions).toEqual(["unload old", "unload other", "load new"]);
  h.recovery.start({ type: "restore", modelIds: ["old", "other"] });
  await h.settled();
  expect(h.actions).toEqual(["unload old", "unload other", "load new", "load old", "load other"]);
  expect(validateLlamaRecoveryState(h.recovery.snapshot())).toMatchObject({
    status: "complete",
    restoreResults: [
      { id: "old", status: "restored" },
      { id: "other", status: "restored" },
    ],
  });
  expect(h.refreshes()).toBe(4);
});

it("reports an uncertain restore and leaves later models unattempted", async () => {
  const h = harness();
  h.failTarget();
  h.failRestore();
  await h.list();
  h.recovery.start({
    type: "load",
    modelId: "new",
    mode: "replace",
    loadedModels: ["old", "other"],
  });
  await h.settled();
  await h.list();
  h.recovery.start({ type: "restore", modelIds: ["old", "other"] });
  await h.settled();
  expect(h.recovery.snapshot()).toMatchObject({
    status: "uncertain",
    restoreModels: ["old", "other"],
    restoreResults: [
      { id: "old", status: "uncertain" },
      { id: "other", status: "not-attempted" },
    ],
  });
  expect(h.actions).not.toContain("load other");
});

it("cancels restoration without starting the remaining models", async () => {
  const h = harness("restore");
  h.failTarget();
  await h.list();
  h.recovery.start({
    type: "load",
    modelId: "new",
    mode: "replace",
    loadedModels: ["old", "other"],
  });
  await h.settled();
  await h.list();
  h.recovery.start({ type: "restore", modelIds: ["old", "other"] });
  await h.entered;
  const operationId = h.recovery.snapshot().operationId;
  if (!operationId) throw new Error("Missing operation ID");
  h.recovery.start({ type: "cancel", operationId });
  await h.settled();
  expect(h.recovery.snapshot()).toMatchObject({
    status: "uncertain",
    restoreModels: ["old", "other"],
    restoreResults: [
      { id: "old", status: "uncertain" },
      { id: "other", status: "not-attempted" },
    ],
  });
  expect(h.actions.slice(-2)).toEqual(["load old", "cancel old"]);
  expect(h.actions).not.toContain("load other");
});
