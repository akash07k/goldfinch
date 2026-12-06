// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { announceForeground } from "../../feedback/foreground-announcement";
import { toastForeground } from "../../feedback/foreground-toast";
import { HttpError } from "../../platform/http";
import { installQuitDraftBridge } from "../../platform/quit-draft";
import { changeSystemPrompt, loadSystemPrompt } from "./system-prompt-api";
import { SystemPromptDialog } from "./system-prompt-dialog";

vi.mock("../../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
vi.mock("../../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
vi.mock("./system-prompt-api", () => ({
  loadSystemPrompt: vi.fn(),
  changeSystemPrompt: vi.fn(),
  loadEffectiveSystemPrompt: vi.fn(),
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

afterEach(() => vi.resetAllMocks());

function button(name: string) {
  const found = [...document.querySelectorAll("button")].find((item) => item.textContent === name);
  if (!found) throw new Error(`Missing button ${name}`);
  return found;
}

it("preserves a global prompt draft on conflict and requires confirmation to discard it", async () => {
  vi.mocked(loadSystemPrompt).mockResolvedValue({
    scope: "global",
    file: "replacement",
    path: "SYSTEM.md",
    revision: "old",
    content: null,
    linked: false,
    activeTrusted: null,
  });
  vi.mocked(changeSystemPrompt).mockRejectedValueOnce(
    new HttpError("The prompt file changed.", 409, "system-prompt-conflict"),
  );
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  try {
    await act(async () => root.render(<SystemPromptDialog available />));
    await act(async () => button("Edit system prompts").click());
    expect(announceForeground).toHaveBeenLastCalledWith("Prompt file loaded.");
    expect(document.body.textContent).toContain("Missing");
    const text = document.querySelector<HTMLTextAreaElement>("#system-prompt-content");
    if (!text) throw new Error("Missing prompt input");
    await act(async () => {
      Reflect.set(HTMLTextAreaElement.prototype, "value", "Keep this draft", text);
      text.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => button("Save prompt").click());
    expect(document.body.textContent).toContain("The prompt file changed.");
    expect(toastForeground).toHaveBeenCalledWith("The prompt file changed.", "error");
    expect(announceForeground).not.toHaveBeenCalledWith("The prompt file changed.");
    expect(text.value).toBe("Keep this draft");
    expect(changeSystemPrompt).toHaveBeenCalledWith(
      expect.objectContaining({ action: "save", revision: "old", content: "Keep this draft" }),
    );
    const close = button("Close prompt editor");
    close.focus();
    await act(async () => close.click());
    expect(document.body.textContent).toContain("Discard the unsaved draft?");
    button("Keep editing").focus();
    await act(async () =>
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "c", altKey: true, bubbles: true, cancelable: true }),
      ),
    );
    expect(document.querySelector<HTMLTextAreaElement>("#system-prompt-content")?.value).toBe(
      "Keep this draft",
    );
    expect(document.activeElement).toBe(close);
    text.focus();
    await act(async () =>
      text.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      ),
    );
    expect(document.activeElement?.textContent).toBe("Discard the unsaved draft?");
    await act(async () =>
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      ),
    );
    expect(document.activeElement).toBe(text);
    expect(text.value).toBe("Keep this draft");
  } finally {
    await act(async () => root.unmount());
    element.remove();
  }
});

it("keeps a draft when the write outcome is uncertain and blocks quitting", async () => {
  vi.mocked(loadSystemPrompt).mockResolvedValue({
    scope: "global",
    file: "replacement",
    path: "SYSTEM.md",
    revision: "a",
    content: "",
    linked: false,
    activeTrusted: null,
  });
  vi.mocked(changeSystemPrompt).mockRejectedValue(new Error("Connection lost."));
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  const reply = vi.fn().mockResolvedValue(undefined);
  const removeBridge = installQuitDraftBridge(reply);
  try {
    await act(async () => root.render(<SystemPromptDialog available />));
    await act(async () => button("Edit system prompts").click());
    const text = document.querySelector<HTMLTextAreaElement>("#system-prompt-content");
    if (!text) throw new Error("Missing prompt input");
    await act(async () => {
      Reflect.set(HTMLTextAreaElement.prototype, "value", "Unsaved", text);
      text.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => button("Save prompt").click());
    expect(text.value).toBe("Unsaved");
    expect(button("Save prompt").disabled).toBe(true);
    expect(document.body.textContent).toContain("The outcome is unconfirmed");
    await act(async () => {
      window.dispatchEvent(new CustomEvent("goldfinch:prepare-quit", { detail: "quit-1" }));
    });
    expect(reply).toHaveBeenCalledWith(
      "quit-1",
      "Save or discard the system prompt draft before quitting.",
      [],
    );
    window.dispatchEvent(new CustomEvent("goldfinch:release-quit", { detail: "quit-1" }));
  } finally {
    removeBridge();
    await act(async () => root.unmount());
    element.remove();
  }
});

it("confirms linked-file removal without deleting its target", async () => {
  vi.mocked(loadSystemPrompt)
    .mockResolvedValueOnce({
      scope: "global",
      file: "replacement",
      path: "SYSTEM.md",
      revision: "a",
      content: "existing",
      linked: true,
      activeTrusted: null,
    })
    .mockResolvedValueOnce({
      scope: "global",
      file: "replacement",
      path: "SYSTEM.md",
      revision: "b",
      content: null,
      linked: false,
      activeTrusted: null,
    });
  vi.mocked(changeSystemPrompt).mockResolvedValue(undefined);
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  try {
    await act(async () => root.render(<SystemPromptDialog available />));
    await act(async () => button("Edit system prompts").click());
    await act(async () => button("Remove prompt file").click());
    expect(document.body.textContent).toContain(
      "The symbolic link will be removed; its target will remain.",
    );
    expect(changeSystemPrompt).not.toHaveBeenCalled();
    await act(async () => button("Remove file").click());
    expect(changeSystemPrompt).toHaveBeenCalledWith({
      scope: "global",
      file: "replacement",
      action: "remove",
      revision: "a",
    });
    expect(document.body.textContent).toContain("Missing");
    expect(document.body.textContent).toContain("Reload an open conversation");
  } finally {
    await act(async () => root.unmount());
    element.remove();
  }
});

it("loads project files for the selected session and protects drafts when it changes", async () => {
  vi.mocked(loadSystemPrompt)
    .mockResolvedValueOnce({
      scope: "global",
      file: "replacement",
      path: "SYSTEM.md",
      revision: "a",
      content: "global",
      linked: false,
      activeTrusted: null,
    })
    .mockResolvedValueOnce({
      scope: "project",
      file: "replacement",
      sessionId: "first",
      path: ".pi\\SYSTEM.md",
      revision: "b",
      content: "",
      linked: false,
      activeTrusted: false,
    })
    .mockResolvedValueOnce({
      scope: "project",
      file: "append",
      sessionId: "first",
      path: ".pi\\APPEND_SYSTEM.md",
      revision: "c",
      content: "append",
      linked: false,
      activeTrusted: false,
    });
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  try {
    await act(async () => root.render(<SystemPromptDialog available sessionId="first" />));
    await act(async () => button("Edit system prompts").click());
    const scope = document.querySelector<HTMLSelectElement>("#prompt-scope");
    const file = document.querySelector<HTMLSelectElement>("#prompt-file");
    if (!scope || !file) throw new Error("Missing file selectors");
    await act(async () => {
      scope.value = "project";
      scope.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(document.body.textContent).toContain("saving does not grant trust");
    expect(document.body.textContent).toContain("Exists");
    await act(async () => {
      file.value = "append";
      file.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(loadSystemPrompt).toHaveBeenLastCalledWith({
      scope: "project",
      file: "append",
      sessionId: "first",
    });
    const text = document.querySelector<HTMLTextAreaElement>("#system-prompt-content");
    if (!text) throw new Error("Missing prompt input");
    await act(async () => {
      Reflect.set(HTMLTextAreaElement.prototype, "value", "project draft", text);
      text.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => root.render(<SystemPromptDialog available sessionId="second" />));
    expect(text.value).toBe("project draft");
    expect(document.body.textContent).toContain("selected conversation changed");
    expect(button("Save prompt").disabled).toBe(true);
    expect(scope.disabled).toBe(true);
    await act(async () => root.render(<SystemPromptDialog available={false} sessionId="second" />));
    expect(text.disabled).toBe(false);
    expect(document.body.textContent).toContain("Reconnect before changing prompt files");
  } finally {
    await act(async () => root.unmount());
    element.remove();
  }
});

