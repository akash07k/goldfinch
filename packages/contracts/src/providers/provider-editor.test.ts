import { describe, expect, it } from "vite-plus/test";
import { validateProviderEditorAction } from "./provider-editor.js";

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
});
