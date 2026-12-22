import { describe, expect, it } from "vite-plus/test";
import {
  validateProviderDiscoveryRequest,
  validateProviderDiscoveryResult,
  validateProviderEditorAction,
  validateProviderEditorState,
} from "./provider-editor.js";

describe("provider editor actions", () => {
  it("accepts a model edit with JSON-valued sampling changes", () => {
    expect(
      validateProviderEditorAction({
        type: "save-model",
        revision: "revision",
        provider: "local",
        model: "model",
        target: "custom",
        create: false,
        collisionConfirmed: false,
        fields: { contextWindow: 8192, input: ["text", "image"] },
        sampling: {
          set: { temperature: 0.7, extra: { enabled: true }, optional: null },
          remove: ["top_k"],
        },
      }),
    ).toMatchObject({ model: "model" });
  });

  it("rejects unknown fields and invalid model limits", () => {
    const request = {
      type: "save-model",
      revision: "revision",
      provider: "local",
      model: "model",
      target: "override",
      create: false,
      collisionConfirmed: false,
      fields: { contextWindow: 0 },
      sampling: { set: {}, remove: [] },
    };
    expect(() => validateProviderEditorAction(request)).toThrow();
    expect(() =>
      validateProviderEditorAction({ ...request, fields: { unwanted: "value" } }),
    ).toThrow();
  });

  it("validates each provider and model mutation", () => {
    const common = { revision: "revision", provider: "local" };
    expect(
      validateProviderEditorAction({
        ...common,
        type: "save-provider",
        create: true,
        collisionConfirmed: false,
        fields: { name: "Local", baseUrl: "http://localhost", apiKey: "secret" },
      }),
    ).toMatchObject({ type: "save-provider" });
    expect(
      validateProviderEditorAction({
        ...common,
        type: "remove-provider",
        removeCredential: true,
      }),
    ).toMatchObject({ type: "remove-provider" });
    expect(
      validateProviderEditorAction({
        ...common,
        type: "remove-model",
        model: "model",
        target: "custom",
      }),
    ).toMatchObject({ type: "remove-model" });
  });

  it("validates editor state and provider discovery", () => {
    const state = {
      revision: "revision",
      config: { providers: {} },
      models: [],
      registeredProviders: [],
    };
    expect(validateProviderEditorState(state)).toEqual(state);
    expect(validateProviderDiscoveryRequest({ revision: "revision", provider: "local" })).toEqual({
      revision: "revision",
      provider: "local",
    });
    const discovery = { models: [{ id: "model", name: "Model" }] };
    expect(validateProviderDiscoveryResult(discovery)).toEqual(discovery);
    expect(() => validateProviderEditorState({ ...state, revision: "" })).toThrow();
    expect(() =>
      validateProviderDiscoveryResult({ models: [{ id: "", name: "Model" }] }),
    ).toThrow();
  });
});
