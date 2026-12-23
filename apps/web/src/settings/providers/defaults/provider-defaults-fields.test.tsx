// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { ProviderDefaultsState } from "contracts";
import { expect, it, vi } from "vite-plus/test";
import { unavailable } from "../../../test-support/unavailable";
import { ProviderDefaultsFields } from "./provider-defaults-fields";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("offers catalog suggestions and prevents saving after the selected conversation changes", async () => {
  const pair = {
    provider: { value: "local", source: "project" as const, invalid: false },
    model: { value: "old", source: "project" as const, invalid: false },
  };
  const state: ProviderDefaultsState = {
    target: { scope: "project", project: { kind: "selected", sessionId: "old-session" } },
    globalPath: "settings.json",
    projectPath: ".pi\\settings.json",
    projectCwd: "C:\\project",
    projectTrust: true,
    automaticTrustPolicy: null,
    modelContext: "trusted-conversation",
    revisions: { global: "one", project: "two" },
    global: {
      provider: { value: null, source: "none", invalid: false },
      model: { value: null, source: "none", invalid: false },
    },
    project: pair,
    effective: pair,
    effectiveIfTrusted: pair,
    enabledModels: { value: null, source: "none", invalid: false },
    scopeIfTrusted: { value: null, source: "none", invalid: false },
    effectiveScope: "unrestricted",
    models: [{ provider: "local", id: "new", name: "New", available: false }],
  };
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  const render = (value: ProviderDefaultsState) => (
    <ProviderDefaultsFields
      state={value}
      sessionId="new-session"
      draft={{ provider: "local", model: "new" }}
      disabled={false}
      scopeDisabled={false}
      desktopAvailable
      dirty
      needsReload={false}
      onMode={vi.fn()}
      onChooseFolder={vi.fn()}
      onDraft={vi.fn()}
      onSave={vi.fn()}
      onClear={vi.fn()}
      onRevert={vi.fn()}
      onReload={vi.fn()}
    />
  );
  try {
    await act(async () => root.render(render({ ...state, models: [] })));
    const loading = element.querySelector<HTMLSelectElement>("#defaults-models");
    expect(unavailable(loading)).toBe(true);
    await act(async () => root.render(render(state)));
    const ready = element.querySelector<HTMLSelectElement>("#defaults-models");
    expect(ready).not.toBe(loading);
    expect(unavailable(ready)).toBe(false);
    expect(unavailable(element.querySelector<HTMLButtonElement>("button"))).toBe(true);
    expect(element.textContent).toContain("The selected conversation changed");
    const model = element.querySelector<HTMLOptionElement>('#defaults-models option[value="new"]');
    expect(model?.textContent).toContain("unavailable in open conversation");
    const save = [...element.querySelectorAll("button")].find(
      (item) => item.textContent === "Save default",
    );
    expect(unavailable(save)).toBe(true);
    expect(unavailable(element.querySelector<HTMLSelectElement>("#defaults-scope"))).toBe(true);
  } finally {
    await act(async () => root.unmount());
    element.remove();
  }
});
