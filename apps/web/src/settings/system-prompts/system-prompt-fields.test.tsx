// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { SystemPromptResult } from "contracts";
import { expect, it, vi } from "vite-plus/test";
import { unavailable } from "../../test-support/unavailable";
import { SystemPromptFields } from "./system-prompt-fields";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("distinguishes missing and empty files and prevents stale project writes", async () => {
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  const onSelect = vi.fn();
  const state: SystemPromptResult = {
    scope: "global",
    file: "replacement",
    path: "SYSTEM.md",
    revision: "a",
    content: null,
    linked: false,
    activeTrusted: null,
  };
  const props = {
    state,
    draft: "",
    busy: false,
    writing: false,
    available: true,
    dirty: false,
    needsReload: false,
    onSelect,
    onDraft: vi.fn(),
    onSave: vi.fn(),
    onRemove: vi.fn(),
    onRevert: vi.fn(),
    onReload: vi.fn(),
  };
  try {
    await act(async () => root.render(<SystemPromptFields {...props} />));
    expect(element.textContent).toContain("Missing");
    const scope = element.querySelector<HTMLSelectElement>("#prompt-scope");
    expect(unavailable(scope?.options[1])).toBe(true);
    await act(async () =>
      root.render(
        <SystemPromptFields
          {...props}
          sessionId="new-session"
          state={{ ...state, scope: "project", sessionId: "old-session", content: "" }}
        />,
      ),
    );
    expect(element.textContent).toContain("Exists");
    expect(element.textContent).toContain("selected conversation changed");
    const save = [...element.querySelectorAll("button")].find((item) =>
      item.textContent?.includes("Save prompt"),
    );
    expect(unavailable(save)).toBe(true);
  } finally {
    await act(async () => root.unmount());
    element.remove();
  }
});
