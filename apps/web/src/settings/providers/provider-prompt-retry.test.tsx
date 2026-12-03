// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { ProviderSetupState } from "contracts";
import { expect, it, vi } from "vite-plus/test";
import { loadProviderSetup, sendProviderAction } from "./provider-api";
import { ProviderSetupDialog } from "./provider-setup-dialog";

vi.mock("./provider-api", () => ({ loadProviderSetup: vi.fn(), sendProviderAction: vi.fn() }));
vi.mock("../../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("retains a failed provider response for retry and clears it after acceptance", async () => {
  const state: ProviderSetupState = {
    providers: [{ id: "example", name: "Example", status: { configured: false }, methods: [] }],
    flow: {
      id: "flow",
      provider: "example",
      operation: "api_key",
      status: "working",
      prompt: { type: "secret", id: "prompt", message: "API key" },
      notices: [],
    },
  };
  vi.mocked(loadProviderSetup).mockImplementation(async () => structuredClone(state));
  let attempts = 0;
  vi.mocked(sendProviderAction).mockImplementation(async (action) => {
    if (action.type === "respond" && ++attempts === 1) throw new Error("offline");
  });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<ProviderSetupDialog />));
    const open = [...document.querySelectorAll("button")].find(
      (item) => item.textContent === "Provider management",
    );
    if (!open) throw new Error("Missing provider management");
    await act(async () => open.click());
    const input = document.querySelector<HTMLInputElement>("#provider-answer");
    const form = input?.closest("form");
    if (!input || !form) throw new Error("Missing provider prompt");
    await act(async () => {
      Reflect.set(HTMLInputElement.prototype, "value", "fixture-secret", input);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () =>
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    expect(input.value).toBe("fixture-secret");
    expect(document.body.textContent).not.toContain("fixture-secret");
    await act(async () =>
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    expect(input.value).toBe("");
    expect(attempts).toBe(2);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.resetAllMocks();
  }
});
