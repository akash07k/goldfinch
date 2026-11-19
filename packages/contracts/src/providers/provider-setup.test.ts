import { describe, expect, it } from "vite-plus/test";
import { validateProviderSetupAction, validateProviderSetupState } from "./provider-setup.js";

describe("provider setup contract", () => {
  it("accepts supported prompt and device-code state", () => {
    const state = {
      providers: [
        {
          id: "provider",
          name: "Provider",
          status: { configured: false },
          methods: [{ type: "oauth", name: "Account" }],
        },
      ],
      flow: {
        id: "flow",
        provider: "provider",
        operation: "oauth",
        status: "working",
        prompt: {
          type: "select",
          id: "prompt",
          message: "Choose an account",
          options: [{ id: "account", label: "Account", description: "Test" }],
        },
        notices: [
          { type: "device_code", userCode: "code", verificationUri: "https://example.test" },
        ],
      },
    };
    expect(validateProviderSetupState(state)).toEqual(state);
  });

  it("rejects unsupported actions, extra properties and malformed prompts", () => {
    expect(() =>
      validateProviderSetupAction({ type: "login", provider: "p", method: "unknown" }),
    ).toThrow();
    expect(() => validateProviderSetupAction({ type: "cancel", id: "f", secret: "x" })).toThrow();
    expect(() =>
      validateProviderSetupState({
        providers: [],
        flow: {
          id: "flow",
          provider: "provider",
          operation: "oauth",
          status: "working",
          prompt: { type: "select", id: "prompt", message: "Choose", options: ["not an option"] },
          notices: [],
        },
      }),
    ).toThrow();
  });

  it("accepts required secret prompts", () => {
    const state = {
      providers: [],
      flow: {
        id: "flow",
        provider: "provider",
        operation: "api_key",
        status: "working",
        prompt: { type: "secret", id: "prompt", message: "API key", required: true },
        notices: [],
      },
    };
    expect(validateProviderSetupState(state)).toEqual(state);
  });
});
