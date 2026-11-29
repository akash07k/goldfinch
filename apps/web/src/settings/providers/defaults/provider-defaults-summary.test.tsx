// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { ProviderDefaultsState } from "contracts";
import { expect, it } from "vite-plus/test";
import { ProviderDefaultsSummary } from "./provider-defaults-summary";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("describes mixed inheritance and an undecided project trust decision", async () => {
  const global = {
    provider: { value: "local", source: "global" as const, invalid: false },
    model: { value: "global-model", source: "global" as const, invalid: false },
  };
  const project = {
    provider: { value: null, source: "none" as const, invalid: false },
    model: { value: "model", source: "project" as const, invalid: false },
  };
  const state: ProviderDefaultsState = {
    target: { scope: "project", project: { kind: "folder", cwd: "C:\\project" } },
    globalPath: "C:\\agent\\settings.json",
    projectPath: "C:\\project\\.pi\\settings.json",
    projectCwd: "C:\\project",
    projectTrust: null,
    automaticTrustPolicy: null,
    modelContext: "setup",
    revisions: { global: "one", project: "two" },
    global,
    project,
    effective: null,
    enabledModels: null,
    effectiveIfTrusted: { provider: global.provider, model: project.model },
    scopeIfTrusted: { value: ["local/*"], source: "global", invalid: false },
    effectiveScope: "unknown",
    effectiveScopeIfTrusted: "excluded",
    effectiveScopeIfUntrusted: "excluded",
    models: [],
  };
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  try {
    await act(async () => root.render(<ProviderDefaultsSummary state={state} />));
    expect(element.textContent).toContain("Project trust is undecided");
    expect(element.textContent).toContain("Default if trusted");
    expect(element.textContent).toContain("local (global)");
    expect(element.textContent).toContain("model (project)");
    expect(element.textContent).toContain("Default if untrusted");
    expect(element.textContent).toContain("Not set");
    expect(element.textContent).toContain("global scope: local/*");
    expect(element.textContent).toContain(
      "If trusted, the default does not match the enabled-model scope",
    );
    expect(element.textContent).toContain(
      "If untrusted, the default does not match the enabled-model scope",
    );
    for (const policy of ["always", "never"] as const) {
      await act(async () =>
        root.render(
          <ProviderDefaultsSummary
            state={{
              ...state,
              automaticTrustPolicy: policy,
              effective: policy === "always" ? state.effectiveIfTrusted : state.global,
              modelContext: policy === "always" ? "untrusted-conversation" : "trusted-conversation",
            }}
          />,
        ),
      );
      expect(element.textContent).toContain(`Pi's global trust policy is ${policy}`);
      expect(element.textContent).toContain(
        policy === "always" ? "will trust project resources" : "will not trust project resources",
      );
      expect(element.textContent).toContain("Effective default");
      expect(element.textContent).not.toContain("Project trust is undecided");
      expect(element.textContent).not.toContain("not in the current Pi model catalog");
    }
  } finally {
    await act(async () => root.unmount());
    element.remove();
  }
});

it("reports an incomplete catalog and unknown scope without claiming the model is missing", async () => {
  const pair = {
    provider: { value: "extension", source: "project" as const, invalid: false },
    model: { value: "model", source: "project" as const, invalid: false },
  };
  const state: ProviderDefaultsState = {
    target: { scope: "project", project: { kind: "folder", cwd: "C:\\project" } },
    globalPath: "settings.json",
    projectPath: ".pi\\settings.json",
    projectCwd: "C:\\project",
    projectTrust: true,
    automaticTrustPolicy: null,
    modelContext: "setup",
    revisions: { global: "one", project: "two" },
    global: pair,
    project: pair,
    effective: pair,
    effectiveIfTrusted: pair,
    enabledModels: { value: ["local/*"], source: "project", invalid: false },
    scopeIfTrusted: { value: ["local/*"], source: "project", invalid: false },
    effectiveScope: "unknown",
    models: [],
  };
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  try {
    await act(async () => root.render(<ProviderDefaultsSummary state={state} />));
    expect(element.textContent).toContain("catalog may omit models");
    expect(element.textContent).toContain("could not be checked against the enabled-model scope");
    expect(element.textContent).not.toContain("not in the current Pi model catalog");
  } finally {
    await act(async () => root.unmount());
    element.remove();
  }
});
