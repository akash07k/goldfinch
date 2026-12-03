// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import {
  changeSystemPrompt,
  loadEffectiveSystemPrompt,
  loadSystemPrompt,
} from "./system-prompt-api";
import { SystemPromptDialog } from "./system-prompt-dialog";

vi.mock("../../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
vi.mock("../../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
vi.mock("./system-prompt-api", () => ({
  loadSystemPrompt: vi.fn(),
  changeSystemPrompt: vi.fn(),
  loadEffectiveSystemPrompt: vi.fn(),
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("copies the runtime snapshot without changing an unsaved file draft", async () => {
  vi.mocked(loadSystemPrompt).mockResolvedValue({
    scope: "global",
    file: "replacement",
    path: "SYSTEM.md",
    revision: "a",
    content: null,
    linked: false,
    activeTrusted: null,
  });
  vi.mocked(loadEffectiveSystemPrompt).mockResolvedValue({
    sessionId: "session",
    text: "Runtime prompt",
    readAt: 12345,
  });
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const button = (name: string) => {
    const item = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (candidate) => candidate.textContent === name,
    );
    if (!item) throw new Error(`Missing button: ${name}`);
    return item;
  };
  try {
    await act(async () =>
      root.render(<SystemPromptDialog sessionId="session" sessionReady available />),
    );
    await act(async () => button("Edit system prompts").click());
    const draft = document.querySelector<HTMLTextAreaElement>("#system-prompt-content");
    if (!draft) throw new Error("Missing file draft");
    await act(async () => {
      Reflect.set(HTMLTextAreaElement.prototype, "value", "Unsaved file draft", draft);
      draft.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => button("Show current system prompt").click());
    await act(async () => button("Copy system prompt").click());
    expect(writeText).toHaveBeenCalledWith("Runtime prompt");
    expect(draft.value).toBe("Unsaved file draft");
    expect(changeSystemPrompt).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    vi.resetAllMocks();
  }
});
