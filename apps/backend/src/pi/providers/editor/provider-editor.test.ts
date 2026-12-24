import { afterEach, expect, it } from "bun:test";
import { rejects } from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { validateProviderEditorAction } from "contracts";
import { createProviderEditor } from "./provider-editor";
import { createProviderSetup } from "../provider-setup";
import { cleanupFixtures, fixture } from "../../test-fixture";

afterEach(cleanupFixtures);

async function setup(contents?: string, credentials?: string) {
  const { agentDir } = await fixture(false);
  const path = join(agentDir, "models.json");
  if (contents !== undefined) await writeFile(path, contents);
  if (credentials !== undefined) await writeFile(join(agentDir, "auth.json"), credentials);
  const runtime = await ModelRuntime.create({
    modelsPath: path,
    authPath: join(agentDir, "auth.json"),
    allowModelNetwork: false,
  });
  const refreshed: (string | undefined)[] = [];
  const providerSetup = createProviderSetup(
    runtime,
    async (provider) => {
      refreshed.push(provider);
    },
    () => {},
    () => "00000000-0000-4000-8000-000000000001",
    async () => {},
  );
  return {
    path,
    runtime,
    refreshed,
    providerSetup,
    editor: createProviderEditor(runtime, providerSetup, path),
  };
}

it("loads the configuration while another provider operation is running", async () => {
  const f = await setup();
  let release!: () => void;
  const busy = f.providerSetup.editConfiguration(
    "local",
    () => new Promise<void>((resolve) => (release = resolve)),
  );
  try {
    await Promise.resolve();
    await rejects(f.providerSetup.refresh(), /already in progress/);
    expect((await f.editor.load()).revision).toBeString();
  } finally {
    release();
    await busy;
    await f.providerSetup.close();
  }
});

it("creates independent providers and models using Pi's shared configuration", async () => {
  const f = await setup();
  try {
    let revision = (await f.editor.load()).revision;
    for (const provider of ["local-one", "local-two"]) {
      await f.editor.apply(
        validateProviderEditorAction({
          type: "save-provider",
          revision,
          provider,
          create: true,
          collisionConfirmed: false,
          fields: {
            baseUrl: "http://localhost:1234/v1",
            api: "openai-completions",
            apiKey: "EMPTY",
          },
        }),
      );
      revision = (await f.editor.load()).revision;
    }
    await f.editor.apply(
      validateProviderEditorAction({
        type: "save-model",
        revision,
        provider: "local-one",
        model: "example",
        target: "custom",
        create: true,
        collisionConfirmed: false,
        fields: { contextWindow: 8192, maxTokens: 1024, input: ["text"], reasoning: false },
        sampling: { set: { temperature: 0.3 }, remove: [] },
      }),
    );
    const config = JSON.parse(await readFile(f.path, "utf8"));
    expect(config.providers["local-two"].baseUrl).toBe("http://localhost:1234/v1");
    expect(config.providers["local-one"].models).toEqual([
      {
        id: "example",
        contextWindow: 8192,
        maxTokens: 1024,
        input: ["text"],
        reasoning: false,
        samplingParams: { temperature: 0.3 },
      },
    ]);
    expect(f.runtime.getModel("local-one", "example")?.contextWindow).toBe(8192);
    expect(f.refreshed).toEqual([
      undefined,
      "local-one",
      undefined,
      "local-two",
      undefined,
      "local-one",
    ]);
  } finally {
    await f.providerSetup.close();
  }
});

it("edits sampling and overrides while preserving unrelated Pi fields", async () => {
  const f = await setup(
    JSON.stringify({
      providers: {
        local: {
          baseUrl: "http://localhost:1234/v1",
          api: "openai-completions",
          apiKey: "EMPTY",
          models: [
            {
              id: "one",
              name: "One",
              samplingParams: { top_k: 9, untouched: true },
              samplingParamsByThinkingLevel: { high: { temperature: 0.1 } },
            },
          ],
        },
      },
    }),
  );
  try {
    let revision = (await f.editor.load()).revision;
    await f.editor.apply(
      validateProviderEditorAction({
        type: "save-model",
        revision,
        provider: "local",
        model: "one",
        target: "custom",
        create: false,
        collisionConfirmed: false,
        fields: { name: "New name" },
        sampling: { set: { temperature: 0.7 }, remove: ["top_k"] },
      }),
    );
    revision = (await f.editor.load()).revision;
    await f.editor.apply(
      validateProviderEditorAction({
        type: "save-model",
        revision,
        provider: "local",
        model: "managed",
        target: "override",
        create: true,
        collisionConfirmed: false,
        fields: { contextWindow: 65536 },
        sampling: { set: { top_p: 0.8 }, remove: [] },
      }),
    );
    const provider = JSON.parse(await readFile(f.path, "utf8")).providers.local;
    expect(provider.models[0]).toEqual({
      id: "one",
      name: "New name",
      samplingParams: { untouched: true, temperature: 0.7 },
      samplingParamsByThinkingLevel: { high: { temperature: 0.1 } },
    });
    expect(provider.modelOverrides.managed).toEqual({
      contextWindow: 65536,
      samplingParams: { top_p: 0.8 },
    });
  } finally {
    await f.providerSetup.close();
  }
});

it("stores arbitrary additional sampling parameter names", async () => {
  const f = await setup(
    JSON.stringify({
      providers: { local: { baseUrl: "http://localhost:1234/v1", api: "openai-completions" } },
    }),
  );
  try {
    const revision = (await f.editor.load()).revision;
    await f.editor.apply(
      validateProviderEditorAction({
        type: "save-model",
        revision,
        provider: "local",
        model: "example",
        target: "custom",
        create: true,
        collisionConfirmed: false,
        fields: {},
        sampling: {
          set: JSON.parse('{"__proto__":{"custom":true},"constructor":"value"}'),
          remove: [],
        },
      }),
    );
    const saved = JSON.parse(await readFile(f.path, "utf8"));
    expect(JSON.stringify(saved.providers.local.models[0].samplingParams)).toBe(
      '{"__proto__":{"custom":true},"constructor":"value"}',
    );
  } finally {
    await f.providerSetup.close();
  }
});

it("rejects stale changes and unconfirmed provider collisions", async () => {
  const f = await setup();
  try {
    const revision = (await f.editor.load()).revision;
    const collision = validateProviderEditorAction({
      type: "save-provider",
      revision,
      provider: "anthropic",
      create: true,
      collisionConfirmed: false,
      fields: { name: "Custom name" },
    });

    await rejects(f.editor.apply(collision), { message: /Confirm/ });
    await writeFile(f.path, '{"providers":{"external":{}}}');
    await rejects(f.editor.apply(collision), { message: /changed outside/ });
    expect(await readFile(f.path, "utf8")).toBe('{"providers":{"external":{}}}');
  } finally {
    await f.providerSetup.close();
  }
});

it("removes one definition and its chosen credential without changing other providers", async () => {
  const f = await setup(
    JSON.stringify({
      providers: {
        first: { baseUrl: "http://localhost:1234/v1", api: "openai-completions" },
        second: { baseUrl: "http://localhost:4321/v1", api: "openai-completions" },
      },
    }),
    JSON.stringify({
      first: { type: "api_key", key: "first-key" },
      second: { type: "api_key", key: "second-key" },
    }),
  );
  try {
    const revision = (await f.editor.load()).revision;
    await f.editor.apply(
      validateProviderEditorAction({
        type: "remove-provider",
        revision,
        provider: "first",
        removeCredential: true,
      }),
    );
    expect(JSON.parse(await readFile(f.path, "utf8")).providers).toEqual({
      second: { baseUrl: "http://localhost:4321/v1", api: "openai-completions" },
    });
    const auth = JSON.parse(await readFile(join(f.path, "..", "auth.json"), "utf8"));
    expect(auth).toEqual({ second: { type: "api_key", key: "second-key" } });
  } finally {
    await f.providerSetup.close();
  }
});

it("removes the empty provider entry when its last model override is removed", async () => {
  const f = await setup(
    JSON.stringify({
      providers: { anthropic: { modelOverrides: { example: { contextWindow: 8192 } } } },
    }),
  );
  try {
    const revision = (await f.editor.load()).revision;
    await f.editor.apply(
      validateProviderEditorAction({
        type: "remove-model",
        revision,
        provider: "anthropic",
        model: "example",
        target: "override",
      }),
    );
    expect(JSON.parse(await readFile(f.path, "utf8")).providers).toEqual({});
    expect(f.runtime.getError()).toBeUndefined();
  } finally {
    await f.providerSetup.close();
  }
});

it("edits the chat model when a decision model shares its ID", async () => {
  const classifier = {
    type: "classifier",
    id: "shared",
    api: "typesafe-system-one",
    contextWindow: 32768,
  };
  const f = await setup(
    JSON.stringify({
      providers: {
        local: {
          baseUrl: "http://localhost:1234/v1",
          api: "openai-completions",
          apiKey: "EMPTY",
          models: [classifier, { id: "shared" }],
        },
      },
    }),
  );
  try {
    await f.editor.apply(
      validateProviderEditorAction({
        type: "save-model",
        revision: (await f.editor.load()).revision,
        provider: "local",
        model: "shared",
        target: "custom",
        create: false,
        collisionConfirmed: false,
        fields: { contextWindow: 8192 },
        sampling: { set: {}, remove: [] },
      }),
    );
    expect(JSON.parse(await readFile(f.path, "utf8")).providers.local.models).toEqual([
      classifier,
      { id: "shared", contextWindow: 8192 },
    ]);
  } finally {
    await f.providerSetup.close();
  }
});

it("keeps a provider that still configures decision models", async () => {
  const classifierModelOverrides = { "jev-latest": { name: "Jev" } };
  const f = await setup(
    JSON.stringify({
      providers: {
        anthropic: {
          modelOverrides: { example: { contextWindow: 8192 } },
          classifierModelOverrides,
        },
      },
    }),
  );
  try {
    await f.editor.apply(
      validateProviderEditorAction({
        type: "remove-model",
        revision: (await f.editor.load()).revision,
        provider: "anthropic",
        model: "example",
        target: "override",
      }),
    );
    expect(JSON.parse(await readFile(f.path, "utf8")).providers.anthropic).toEqual({
      modelOverrides: {},
      classifierModelOverrides,
    });
  } finally {
    await f.providerSetup.close();
  }
});

it("rejects a provider definition that Pi would consider empty", async () => {
  const original = JSON.stringify({ providers: {} });
  const f = await setup(original);
  try {
    const revision = (await f.editor.load()).revision;
    await rejects(
      f.editor.apply(
        validateProviderEditorAction({
          type: "save-provider",
          revision,
          provider: "anthropic",
          create: true,
          collisionConfirmed: true,
          fields: { name: "Custom name" },
        }),
      ),
      { message: /provider configuration/ },
    );
    expect(await readFile(f.path, "utf8")).toBe(original);
  } finally {
    await f.providerSetup.close();
  }
});

it("does not discard other fields when removing the final override would invalidate the provider", async () => {
  const original = JSON.stringify({
    providers: {
      anthropic: { name: "Custom name", modelOverrides: { example: { contextWindow: 8192 } } },
    },
  });

  const f = await setup(original);
  try {
    const revision = (await f.editor.load()).revision;
    await rejects(
      f.editor.apply(
        validateProviderEditorAction({
          type: "remove-model",
          revision,
          provider: "anthropic",
          model: "example",
          target: "override",
        }),
      ),
      { message: /Remove the provider definition/ },
    );
    expect(await readFile(f.path, "utf8")).toBe(original);
  } finally {
    await f.providerSetup.close();
  }
});

it("rejects edits that leave a custom provider without an API before writing", async () => {
  const original = JSON.stringify({
    providers: {
      local: { baseUrl: "http://localhost:1234/v1", api: "openai-completions" },
    },
  });
  const f = await setup(original);
  try {
    const revision = (await f.editor.load()).revision;
    await rejects(
      f.editor.apply(
        validateProviderEditorAction({
          type: "save-provider",
          revision,
          provider: "local",
          create: false,
          collisionConfirmed: false,
          fields: { api: null },
        }),
      ),
      { message: /Choose an API type/ },
    );
    expect(await readFile(f.path, "utf8")).toBe(original);
  } finally {
    await f.providerSetup.close();
  }
});

it("allows a managed provider to return to its inherited endpoint and API", async () => {
  const f = await setup(
    JSON.stringify({
      providers: {
        anthropic: {
          baseUrl: "https://proxy.example.test/v1",
          api: "anthropic-messages",
          modelOverrides: { example: { contextWindow: 8192 } },
        },
      },
    }),
  );
  try {
    const revision = (await f.editor.load()).revision;
    await f.editor.apply(
      validateProviderEditorAction({
        type: "save-provider",
        revision,
        provider: "anthropic",
        create: false,
        collisionConfirmed: false,
        fields: { baseUrl: null, api: null },
      }),
    );
    expect(JSON.parse(await readFile(f.path, "utf8")).providers.anthropic).toEqual({
      modelOverrides: { example: { contextWindow: 8192 } },
    });
    expect(f.runtime.getError()).toBeUndefined();
  } finally {
    await f.providerSetup.close();
  }
});
