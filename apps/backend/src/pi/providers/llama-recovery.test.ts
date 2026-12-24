import { afterEach, expect, it, spyOn } from "bun:test";
import { validateLlamaRecoveryState } from "contracts";
import { allowFixtureOrigin, cleanupFixtures, fixture } from "../test-fixture";
import { loadBundledLlamaClient, type LlamaClient } from "./builtin/llama";
import { createLlamaRecovery } from "./llama-recovery";

afterEach(cleanupFixtures);

function harness(
  client: LlamaClient,
  refresh: () => Promise<void> = async () => {},
  endpoint: () => string = () => "fixture",
) {
  let busy = false;
  let pending = Promise.resolve();
  const recovery = createLlamaRecovery({
    connect: async () => ({
      client,
      router: "http://127.0.0.1:1234",
      endpoint: endpoint(),
    }),
    connectHuggingFace: async () => {
      throw new Error("Unexpected Hugging Face request");
    },
    refresh,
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
  return { recovery, settled: () => pending };
}

it("lists and loads through Pi's client without sending a prompt or unload", async () => {
  await fixture(false);
  let loaded = false;
  const requests: string[] = [];
  const router = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      requests.push(`${request.method} ${path}`);
      if (request.headers.get("authorization") !== "Bearer fixture-key")
        return new Response("Unauthorized", { status: 401 });
      if (request.method === "GET" && path === "/models")
        return Response.json({
          data: [{ id: "fixture", status: { value: loaded ? "loaded" : "unloaded" } }],
        });
      if (request.method === "POST" && path === "/models/load") {
        loaded = true;
        return Response.json({});
      }
      return new Response("Not found", { status: 404 });
    },
  });
  const origin = `http://127.0.0.1:${router.port}`;
  allowFixtureOrigin(origin);
  let refreshed = 0;
  try {
    const Client = await loadBundledLlamaClient();
    const { recovery, settled } = harness(new Client(origin, "fixture-key"), async () => {
      refreshed++;
    });
    recovery.start({ type: "list" });
    expect(validateLlamaRecoveryState(recovery.snapshot()).status).toBe("listing");
    await settled();
    expect(recovery.snapshot()).toMatchObject({
      status: "ready",
      models: [{ id: "fixture", status: "unloaded" }],
    });
    recovery.start({ type: "load", modelId: "fixture" });
    await settled();
    expect(recovery.snapshot()).toMatchObject({
      status: "complete",
      models: [{ id: "fixture", status: "loaded" }],
    });
    expect(refreshed).toBe(1);
    expect(requests.filter((request) => request === "POST /models/load")).toHaveLength(1);
    expect(requests.some((request) => request.includes("/models/unload"))).toBe(false);
    expect(requests.some((request) => request.includes("/chat/completions"))).toBe(false);
  } finally {
    await router.stop(true);
  }
});

it("retains an uncertain result after an interrupted load and prevents duplicate actions", async () => {
  const started = Promise.withResolvers<void>();
  const client: LlamaClient = {
    list: async () => [{ id: "fixture", status: { value: "unloaded" } }],
    load: async () => {},
    unload: async () => {},
    unloadAndWait: async () => {},
    loadAndWait: async () => {
      started.resolve();
      await new Promise<void>(() => {});
      throw new Error("unreachable");
    },
  };
  const { recovery, settled } = harness(client);
  recovery.start({ type: "list" });
  await settled();
  recovery.start({ type: "load", modelId: "fixture" });
  await started.promise;
  expect(recovery.snapshot().status).toBe("loading");
  expect(() => recovery.start({ type: "load", modelId: "fixture" })).toThrow();
  recovery.close();
  await settled();
  expect(recovery.snapshot()).toMatchObject({
    status: "uncertain",
    modelId: "fixture",
    message: expect.stringContaining("may still be loading"),
  });
  expect(() => recovery.start({ type: "refresh" })).toThrow(/check the router/i);
  recovery.start({ type: "list" });
  await settled();
  expect(recovery.snapshot().message).toContain("earlier model operation may still be running");
});

it("distinguishes a loaded model from a failed catalog refresh", async () => {
  const client: LlamaClient = {
    list: async () => [{ id: "fixture", status: { value: "unloaded" } }],
    load: async () => {},
    unload: async () => {},
    unloadAndWait: async () => {},
    loadAndWait: async () => ({ id: "fixture", status: { value: "loaded" } }),
  };
  const { recovery, settled } = harness(client, async () => {
    throw new Error("fixture-secret");
  });
  recovery.start({ type: "list" });
  await settled();
  recovery.start({ type: "load", modelId: "fixture" });
  await settled();
  expect(recovery.snapshot()).toMatchObject({
    status: "failed",
    message: expect.stringContaining("model was loaded"),
    models: [{ id: "fixture", status: "loaded" }],
  });
  expect(JSON.stringify(recovery.snapshot())).not.toContain("fixture-secret");
});

it("reports a router load failure as a definite failure", async () => {
  const client: LlamaClient = {
    list: async () => [{ id: "fixture", status: { value: "unloaded" } }],
    load: async () => {},
    unload: async () => {},
    unloadAndWait: async () => {},
    loadAndWait: async () => {
      throw new Error("Model exited with code 1");
    },
  };
  const { recovery, settled } = harness(client);
  recovery.start({ type: "list" });
  await settled();
  recovery.start({ type: "load", modelId: "fixture" });
  await settled();
  expect(recovery.snapshot()).toMatchObject({
    status: "failed",
    message: expect.stringContaining("Model exited with code 1."),
  });
  recovery.start({ type: "list" });
  await settled();
  expect(recovery.snapshot().status).toBe("ready");
});

it("does not expose raw client or router errors", async () => {
  const client: LlamaClient = {
    list: async () => {
      throw new Error("router reported fixture-secret");
    },
    load: async () => {},
    unload: async () => {},
    unloadAndWait: async () => {},
    loadAndWait: async () => {
      throw new Error("unexpected");
    },
  };
  const { recovery, settled } = harness(client);
  recovery.start({ type: "list" });
  await settled();
  expect(recovery.snapshot().status).toBe("failed");
  expect(recovery.snapshot().message).toContain("Cannot contact");
  expect(JSON.stringify(recovery.snapshot())).not.toContain("fixture-secret");
});

it("does not load a model after the configured router changes", async () => {
  let endpoint = "first";
  let loads = 0;
  const client: LlamaClient = {
    list: async () => [{ id: "fixture", status: { value: "unloaded" } }],
    load: async () => {},
    unload: async () => {},
    unloadAndWait: async () => {},
    loadAndWait: async () => {
      loads++;
      return { id: "fixture", status: { value: "loaded" } };
    },
  };
  const { recovery, settled } = harness(
    client,
    async () => {},
    () => endpoint,
  );
  recovery.start({ type: "list" });
  await settled();
  endpoint = "second";
  recovery.start({ type: "load", modelId: "fixture" });
  await settled();
  expect(recovery.snapshot()).toMatchObject({
    status: "failed",
    message: expect.stringContaining("router changed"),
  });
  expect(loads).toBe(0);
});

it("refreshes the catalog for an already loaded model without another load", async () => {
  let loads = 0;
  let refreshes = 0;
  const client: LlamaClient = {
    list: async () => [{ id: "fixture", status: { value: "sleeping" } }],
    load: async () => {},
    unload: async () => {},
    unloadAndWait: async () => {},
    loadAndWait: async () => {
      loads++;
      return { id: "fixture", status: { value: "loaded" } };
    },
  };
  const { recovery, settled } = harness(client, async () => {
    refreshes++;
  });
  recovery.start({ type: "list" });
  await settled();
  recovery.start({ type: "refresh" });
  await settled();
  expect(recovery.snapshot().status).toBe("complete");
  expect(refreshes).toBe(1);
  expect(loads).toBe(0);
});

it("does not start a router request if setup closes while obtaining credentials", async () => {
  const entered = Promise.withResolvers<void>();
  const connection = Promise.withResolvers<{
    client: LlamaClient;
    router: string;
    endpoint: string;
  }>();
  let requests = 0;
  let pending = Promise.resolve();
  const recovery = createLlamaRecovery({
    connect: async () => {
      entered.resolve();
      return connection.promise;
    },
    refresh: async () => {},
    connectHuggingFace: async () => {
      throw new Error("Unexpected Hugging Face request");
    },
    run(operation) {
      pending = Promise.resolve().then(operation);
    },
  });
  recovery.start({ type: "list" });
  await entered.promise;
  recovery.close();
  await pending;
  connection.resolve({
    client: {
      list: async () => {
        requests++;
        return [];
      },
      load: async () => {},
      unload: async () => {},
      unloadAndWait: async () => {},
      loadAndWait: async () => ({ id: "fixture", status: { value: "loaded" } }),
    },
    router: "http://127.0.0.1:1234",
    endpoint: "fixture",
  });
  await Bun.sleep(0);
  expect(requests).toBe(0);
  expect(recovery.snapshot().status).toBe("failed");
});

it("unloads the selected sleeping model and refreshes the catalog", async () => {
  let status = "sleeping";
  let unloads = 0;
  let refreshes = 0;
  const client: LlamaClient = {
    list: async () => [{ id: "fixture", status: { value: status } }],
    load: async () => {},
    loadAndWait: async () => ({ id: "fixture", status: { value: "loaded" } }),
    unload: async () => {},
    unloadAndWait: async () => {
      unloads++;
      status = "unloaded";
    },
  };
  const { recovery, settled } = harness(client, async () => {
    refreshes++;
  });
  recovery.start({ type: "list" });
  await settled();
  recovery.start({ type: "unload", modelId: "fixture" });
  await settled();
  expect(recovery.snapshot()).toMatchObject({
    status: "complete",
    models: [{ id: "fixture", status: "unloaded" }],
    message: expect.stringContaining("unloaded"),
  });
  expect(unloads).toBe(1);
  expect(refreshes).toBe(1);
});

it("reports an unknown unload outcome if the model disappears", async () => {
  let removed = false;
  let refreshes = 0;
  const client: LlamaClient = {
    list: async () => (removed ? [] : [{ id: "fixture", status: { value: "loaded" } }]),
    load: async () => {},
    loadAndWait: async () => ({ id: "fixture", status: { value: "loaded" } }),
    unload: async () => {},
    unloadAndWait: async () => {
      removed = true;
    },
  };
  const { recovery, settled } = harness(client, async () => {
    refreshes++;
  });
  recovery.start({ type: "list" });
  await settled();
  recovery.start({ type: "unload", modelId: "fixture" });
  await settled();
  expect(recovery.snapshot()).toMatchObject({
    status: "uncertain",
    message: expect.stringContaining("unknown"),
  });
  expect(refreshes).toBe(0);
});

it("does not unload when the selected model has changed since listing", async () => {
  let status = "loaded";
  let unloads = 0;
  const client: LlamaClient = {
    list: async () => [{ id: "fixture", status: { value: status } }],
    load: async () => {},
    loadAndWait: async () => ({ id: "fixture", status: { value: "loaded" } }),
    unload: async () => {},
    unloadAndWait: async () => {
      unloads++;
    },
  };
  const { recovery, settled } = harness(client);
  recovery.start({ type: "list" });
  await settled();
  status = "unloaded";
  recovery.start({ type: "unload", modelId: "fixture" });
  await settled();
  expect(recovery.snapshot()).toMatchObject({
    status: "failed",
    message: expect.stringContaining("model changed"),
  });
  expect(unloads).toBe(0);
});

it("does not unload a model on a different configured router", async () => {
  let endpoint = "first";
  let unloads = 0;
  const client: LlamaClient = {
    list: async () => [{ id: "fixture", status: { value: "loaded" } }],
    load: async () => {},
    loadAndWait: async () => ({ id: "fixture", status: { value: "loaded" } }),
    unload: async () => {},
    unloadAndWait: async () => {
      unloads++;
    },
  };
  const { recovery, settled } = harness(
    client,
    async () => {},
    () => endpoint,
  );
  recovery.start({ type: "list" });
  await settled();
  endpoint = "second";
  recovery.start({ type: "unload", modelId: "fixture" });
  await settled();
  expect(recovery.snapshot().message).toContain("router changed");
  expect(unloads).toBe(0);
});

it("allows retrying a failed catalog refresh after the last model is unloaded", async () => {
  let status = "loaded";
  let refreshes = 0;
  const client: LlamaClient = {
    list: async () => [{ id: "fixture", status: { value: status } }],
    load: async () => {},
    loadAndWait: async () => ({ id: "fixture", status: { value: "loaded" } }),
    unload: async () => {},
    unloadAndWait: async () => {
      status = "unloaded";
    },
  };
  const { recovery, settled } = harness(client, async () => {
    if (++refreshes === 1) throw new Error("refresh failed");
  });
  recovery.start({ type: "list" });
  await settled();
  recovery.start({ type: "unload", modelId: "fixture" });
  await settled();
  expect(recovery.snapshot()).toMatchObject({
    status: "failed",
    message: expect.stringContaining("model was unloaded"),
  });
  recovery.start({ type: "refresh" });
  await settled();
  expect(recovery.snapshot().status).toBe("complete");
  expect(refreshes).toBe(2);
});

it("waits for a slow model load without a time limit", async () => {
  const timeout = new AbortController();
  const timeoutSpy = spyOn(AbortSignal, "timeout").mockReturnValue(timeout.signal);
  const entered = Promise.withResolvers<void>();
  const loaded = Promise.withResolvers<void>();
  let status = "unloaded";
  const client: LlamaClient = {
    list: async () => [{ id: "fixture", status: { value: status } }],
    load: async () => {},
    loadAndWait: async () => {
      entered.resolve();
      await loaded.promise;
      status = "loaded";
      return { id: "fixture", status: { value: status } };
    },
    unload: async () => {},
    unloadAndWait: async () => {},
  };
  try {
    const { recovery, settled } = harness(client);
    recovery.start({ type: "list" });
    await settled();
    recovery.start({ type: "load", modelId: "fixture" });
    await entered.promise;
    timeout.abort(new DOMException("Timed out", "TimeoutError"));
    loaded.resolve();
    await settled();
    expect(recovery.snapshot().status).toBe("complete");
  } finally {
    timeoutSpy.mockRestore();
  }
});

it("reports an unknown outcome when an unload request times out", async () => {
  const timeout = new AbortController();
  const timeoutSpy = spyOn(AbortSignal, "timeout").mockReturnValue(timeout.signal);
  const entered = Promise.withResolvers<void>();
  const client: LlamaClient = {
    list: async () => [{ id: "fixture", status: { value: "loaded" } }],
    load: async () => {},
    loadAndWait: async () => ({ id: "fixture", status: { value: "loaded" } }),
    unload: async () => {},
    unloadAndWait: async () => {
      entered.resolve();
      await new Promise<void>(() => {});
    },
  };
  try {
    const { recovery, settled } = harness(client);
    recovery.start({ type: "list" });
    await settled();
    recovery.start({ type: "unload", modelId: "fixture" });
    await entered.promise;
    timeout.abort(new DOMException("Timed out", "TimeoutError"));
    await settled();
    expect(recovery.snapshot()).toMatchObject({
      status: "uncertain",
      message: expect.stringContaining("unload outcome is unknown"),
    });
  } finally {
    timeoutSpy.mockRestore();
  }
});

it("reports an unrefreshed catalog when session refresh times out after unload", async () => {
  const timeout = new AbortController();
  const timeoutSpy = spyOn(AbortSignal, "timeout").mockReturnValue(timeout.signal);
  const entered = Promise.withResolvers<void>();
  let status = "loaded";
  const client: LlamaClient = {
    list: async () => [{ id: "fixture", status: { value: status } }],
    load: async () => {},
    loadAndWait: async () => ({ id: "fixture", status: { value: "loaded" } }),
    unload: async () => {},
    unloadAndWait: async () => {
      status = "unloaded";
    },
  };
  let pending = Promise.resolve();
  const recovery = createLlamaRecovery({
    connect: async () => ({ client, router: "http://127.0.0.1:1234", endpoint: "fixture" }),
    connectHuggingFace: async () => {
      throw new Error("Unexpected Hugging Face request");
    },
    refresh: async (signal) => {
      entered.resolve();
      await new Promise<void>((_resolve, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
      );
    },
    run(operation) {
      pending = Promise.resolve().then(operation);
    },
  });
  try {
    recovery.start({ type: "list" });
    await pending;
    recovery.start({ type: "unload", modelId: "fixture" });
    await entered.promise;
    timeout.abort(new DOMException("Timed out", "TimeoutError"));
    await pending;
    expect(recovery.snapshot()).toMatchObject({
      status: "failed",
      message: expect.stringContaining("model was unloaded, but Pi's model catalog"),
    });
  } finally {
    timeoutSpy.mockRestore();
  }
});
