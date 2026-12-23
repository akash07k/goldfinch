// @vitest-environment happy-dom
import { act, createRef } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { unavailable } from "../../test-support/unavailable";
import type { ConversationState } from "contracts";
import {
  cycleThinking,
  loadModels,
  selectModel,
  selectThinking,
} from "../../conversation/conversation";
import { announceForeground } from "../../feedback/foreground-announcement";
import { toastForeground } from "../../feedback/foreground-toast";
import { createSessionReferences } from "../session-references";
import { SessionReferencesProvider } from "../session-references-provider";
import { SessionModels, type SessionControls } from "./session-models";

vi.mock("../../conversation/conversation", () => ({
  cycleThinking: vi.fn(),
  loadModels: vi.fn(),
  selectModel: vi.fn(),
  selectThinking: vi.fn(),
}));
vi.mock("../../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
vi.mock("../../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

afterEach(() => vi.resetAllMocks());

const firstModel = { provider: "first", id: "one", name: "One" };
const secondModel = { provider: "second", id: "two", name: "Two" };
const session: NonNullable<ConversationState["session"]> = {
  sessionId: "one",
  cwd: "C:\\project",
  status: "ready",
  idle: true,
  model: firstModel,
  thinkingLevel: "low",
  thinkingLevels: ["off", "low", "high"],
  inputs: [],
  diagnostics: [],
  entries: [],
};

it("displays and searches Pi model labels and prioritizes lower ranks", async () => {
  const cached = { provider: "local", id: "cache", name: "Shared", label: "hf cache", rank: 2 };
  const preset = { provider: "local", id: "preset", name: "Shared", label: "preset", rank: 0 };
  vi.mocked(loadModels).mockResolvedValue({ all: [cached, preset], scoped: [] });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<SessionModels session={session} connected />));
    const search = input("session-model");
    await press(search, { key: "l", ctrlKey: true });
    let items = [...document.querySelectorAll('[role="option"]')];
    expect(items.map((item) => item.textContent)).toEqual([
      "Shared (local/preset) — preset",
      "Shared (local/cache) — hf cache",
    ]);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
        search,
        "hf cache",
      );
      search.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" }));
    });
    items = [...document.querySelectorAll('[role="option"]')];
    expect(items.map((item) => item.textContent)).toEqual(["Shared (local/cache) — hf cache"]);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("does not reopen an open model list after reconnecting", async () => {
  vi.mocked(loadModels).mockResolvedValue({ all: [firstModel, secondModel], scoped: [] });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<SessionModels session={session} connected />));
    await press(input("session-model"), { key: "l", ctrlKey: true });
    expect(document.querySelector('[role="option"]')).not.toBeNull();
    await act(async () => root.render(<SessionModels session={session} connected={false} />));
    await act(async () => root.render(<SessionModels session={session} connected />));
    expect(input("session-model").getAttribute("aria-expanded")).toBe("false");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

function button(text: string) {
  const found = [...document.querySelectorAll("button")].find((item) =>
    item.textContent?.includes(text),
  );
  if (!found) throw new Error(`Missing button: ${text}`);
  return found;
}

function input(id: string) {
  const found = document.querySelector<HTMLInputElement>(`#${id}`);
  if (!found) throw new Error(`Missing input: ${id}`);
  return found;
}

async function press(target: HTMLElement, options: KeyboardEventInit) {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...options });
  await act(async () => target.dispatchEvent(event));
  return event;
}

it("opens scoped search, switches scope, and selects only on explicit confirmation", async () => {
  const thirdModel = { provider: "first", id: "three", name: "Three" };
  vi.mocked(loadModels).mockResolvedValue({
    scoped: [firstModel],
    all: [firstModel, secondModel, thirdModel],
  });
  vi.mocked(selectModel).mockResolvedValue();
  const container = document.createElement("div");
  const editor = document.createElement("textarea");
  editor.id = "conversation-draft";
  document.body.append(container, editor);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<SessionModels session={session} connected />));
    const search = input("session-model");
    expect(search.getAttribute("aria-keyshortcuts")).toBe("Control+L");
    await act(async () => editor.focus());
    expect((await press(editor, { key: "l", ctrlKey: true })).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(search);
    // Typing must replace the current model label rather than extend it.
    expect([search.selectionStart, search.selectionEnd]).toEqual([0, search.value.length]);
    search.setSelectionRange(2, 2);
    await act(async () => search.click());
    expect([search.selectionStart, search.selectionEnd]).toEqual([0, search.value.length]);
    expect(loadModels).toHaveBeenCalledWith("one");
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.body.textContent).toContain("Show all configured models");
    expect(document.body.textContent).not.toContain("Two (second/two)");
    expect(selectModel).not.toHaveBeenCalled();
    await act(async () => {
      button("Show all configured models").focus();
      button("Show all configured models").click();
    });
    await press(search, { key: "l", ctrlKey: true });
    expect(document.body.textContent).toContain("Two (second/two)");
    const groups = [...document.querySelectorAll('[role="listbox"] [role="group"]')];
    expect(groups.map((group) => group.textContent)).toEqual([
      "firstOne (first/one)Three (first/three)",
      "secondTwo (second/two)",
    ]);
    expect(groups.every((group) => group.getAttribute("aria-labelledby"))).toBe(true);
    expect(selectModel).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(search);
    search.focus();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
        search,
        "second",
      );
      search.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" }));
    });
    expect(document.querySelector('[role="listbox"]')?.textContent).toContain("Two (second/two)");
    expect(document.querySelector('[role="listbox"]')?.textContent).not.toContain(
      "One (first/one)",
    );
    expect(document.querySelectorAll('[role="listbox"] [role="group"]')).toHaveLength(1);
    const active = search.getAttribute("aria-activedescendant");
    expect(active && document.getElementById(active)?.textContent).toBe("Two (second/two)");
    expect(selectModel).not.toHaveBeenCalled();
    await press(search, { key: "Enter" });
    expect(selectModel).toHaveBeenCalledWith({ sessionId: "one", provider: "second", id: "two" });
    expect(announceForeground).toHaveBeenCalledWith("Model Two (second/two).");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    editor.remove();
  }
});

it("suppresses the model picker's third-party empty-state live region", async () => {
  vi.mocked(loadModels).mockResolvedValue({ scoped: [], all: [firstModel] });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<SessionModels session={session} connected />));
    const search = input("session-model");
    await press(search, { key: "l", ctrlKey: true });
    expect(announceForeground).toHaveBeenCalledWith("Loading models.");
    vi.mocked(announceForeground).mockClear();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
        search,
        "no such model",
      );
      search.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" }));
    });
    const empty = document.querySelector('[data-slot="combobox-empty"]');
    expect(empty?.textContent).toBe("No models found.");
    expect(empty?.getAttribute("role")).toBe("none");
    expect(empty?.getAttribute("aria-live")).toBe("off");
    expect(announceForeground).toHaveBeenCalledExactlyOnceWith("No models found.");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
        search,
        "still no model",
      );
      search.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" }));
    });
    expect(announceForeground).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("announces an empty thinking search without a live region", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<SessionModels session={session} connected />));
    const search = input("session-thinking");
    await act(async () =>
      search.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 })),
    );
    vi.mocked(announceForeground).mockClear();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
        search,
        "unmatched",
      );
      search.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" }));
    });
    const empty = document.querySelector('[data-slot="combobox-empty"]');
    expect(empty?.textContent).toBe("No thinking levels found.");
    expect(empty?.getAttribute("role")).toBe("none");
    expect(empty?.getAttribute("aria-live")).toBe("off");
    expect(announceForeground).toHaveBeenCalledExactlyOnceWith("No thinking levels found.");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("keeps inputs focused during pending changes without stealing later focus", async () => {
  let finishModel!: () => void;
  let finishThinking!: (value: "high") => void;
  vi.mocked(loadModels).mockResolvedValue({ scoped: [], all: [secondModel] });
  vi.mocked(selectModel).mockReturnValue(new Promise((resolve) => (finishModel = resolve)));
  vi.mocked(selectThinking).mockReturnValue(new Promise((resolve) => (finishThinking = resolve)));
  const container = document.createElement("div");
  const editor = document.createElement("textarea");
  document.body.append(container, editor);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<SessionModels session={session} connected />));
    const model = input("session-model");
    const thinking = input("session-thinking");
    await act(async () => model.focus());
    await press(model, { key: "l", ctrlKey: true });
    await press(model, { key: "ArrowDown" });
    await press(model, { key: "Enter" });
    expect(selectModel).toHaveBeenCalledOnce();
    expect(unavailable(model)).toBe(false);
    expect(model.readOnly).toBe(true);
    expect(document.activeElement).toBe(model);
    await press(model, { key: "t", altKey: true });
    expect(cycleThinking).not.toHaveBeenCalled();
    await act(async () => editor.focus());
    await act(async () => finishModel());
    expect(document.activeElement).toBe(editor);
    await act(async () => thinking.focus());
    await press(thinking, { key: "ArrowDown" });
    await press(thinking, { key: "ArrowDown" });
    await press(thinking, { key: "ArrowDown" });
    await press(thinking, { key: "Enter" });
    expect(selectThinking).toHaveBeenCalledOnce();
    expect(unavailable(thinking)).toBe(false);
    expect(thinking.readOnly).toBe(true);
    expect(document.activeElement).toBe(thinking);
    await act(async () => finishThinking("high"));
    expect(document.activeElement).toBe(thinking);
    expect(container.querySelector('[data-slot="input-group-button"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    editor.remove();
  }
});

it("reports model catalog errors and keeps the selected model unchanged", async () => {
  vi.mocked(loadModels).mockRejectedValue(new Error("Catalog unavailable"));
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<SessionModels session={session} connected />));
    await press(input("session-model"), { key: "l", ctrlKey: true });
    expect(container.textContent).toContain("Catalog unavailable");
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(toastForeground).toHaveBeenCalledExactlyOnceWith("Catalog unavailable", "error");
    expect(announceForeground).not.toHaveBeenCalledWith("Catalog unavailable");
    expect(selectModel).not.toHaveBeenCalled();
    expect(input("session-model").value).toContain("One (first/one)");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("reports a failed thinking change without a live region", async () => {
  vi.mocked(cycleThinking).mockRejectedValue(new Error("Cannot change thinking"));
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<SessionModels session={session} connected />));
    await press(input("session-thinking"), { key: "t", altKey: true });
    expect(container.textContent).toContain("Cannot change thinking");
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(toastForeground).toHaveBeenCalledExactlyOnceWith("Cannot change thinking", "error");
    expect(announceForeground).not.toHaveBeenCalledWith("Cannot change thinking");
    expect(input("session-thinking").value).toBe("low");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("opens both trigger-free controls when their inputs are clicked", async () => {
  vi.mocked(loadModels).mockResolvedValue({ scoped: [], all: [firstModel] });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<SessionModels session={session} connected />));
    const model = input("session-model");
    const thinking = input("session-thinking");
    await act(async () =>
      model.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 })),
    );
    expect(model.getAttribute("aria-expanded")).toBe("true");
    for (const options of [
      { ctrlKey: true },
      { altKey: true },
      { metaKey: true },
      { shiftKey: true },
      { isComposing: true },
      { keyCode: 229 },
    ]) {
      expect((await press(model, { key: "Escape", ...options })).defaultPrevented).toBe(false);
      expect(model.getAttribute("aria-expanded")).toBe("true");
    }
    await press(model, { key: "Escape" });
    await act(async () =>
      thinking.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 })),
    );
    expect(thinking.getAttribute("aria-expanded")).toBe("true");
    expect((await press(thinking, { key: "Escape", ctrlKey: true })).defaultPrevented).toBe(false);
    expect(thinking.getAttribute("aria-expanded")).toBe("true");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("shows all models when a previously chosen scope disappears", async () => {
  vi.mocked(loadModels)
    .mockResolvedValueOnce({ scoped: [firstModel], all: [firstModel, secondModel] })
    .mockResolvedValueOnce({ scoped: [], all: [firstModel, secondModel] });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<SessionModels session={session} connected />));
    const search = input("session-model");
    await press(search, { key: "l", ctrlKey: true });
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
        search,
        "second",
      );
      search.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" }));
    });
    expect(announceForeground).toHaveBeenLastCalledWith("No scoped models found.");
    await act(async () => button("Show all configured models").click());
    await act(async () => button("Show scoped models").click());
    await press(search, { key: "Escape" });
    await press(search, { key: "l", ctrlKey: true });
    expect(document.querySelector('[role="listbox"]')?.textContent).toContain("Two (second/two)");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("cycles thinking without intercepting unrelated editing, dialogs, or composition", async () => {
  vi.mocked(cycleThinking).mockResolvedValueOnce("high").mockResolvedValueOnce(null);
  vi.mocked(selectThinking).mockResolvedValue("high");
  const container = document.createElement("div");
  const editor = document.createElement("textarea");
  const unrelated = document.createElement("input");
  const dialog = document.createElement("div");
  editor.id = "conversation-draft";
  dialog.setAttribute("role", "dialog");
  document.body.append(container, editor, unrelated);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<SessionModels session={session} connected />));
    expect((await press(editor, { key: "t", altKey: true })).defaultPrevented).toBe(true);
    expect(cycleThinking).toHaveBeenCalledWith("one");
    expect(announceForeground).toHaveBeenLastCalledWith("Thinking level high.");
    await press(editor, { key: "t", altKey: true });
    expect(announceForeground).toHaveBeenLastCalledWith("Thinking is unsupported for this model.");
    expect((await press(unrelated, { key: "t", altKey: true })).defaultPrevented).toBe(false);
    expect(
      (await press(editor, { key: "l", ctrlKey: true, isComposing: true })).defaultPrevented,
    ).toBe(false);
    document.body.append(dialog);
    expect((await press(dialog, { key: "l", ctrlKey: true })).defaultPrevented).toBe(false);
    dialog.remove();
    const thinking = input("session-thinking");
    vi.mocked(cycleThinking).mockResolvedValueOnce("low");
    expect((await press(thinking, { key: "t", altKey: true })).defaultPrevented).toBe(true);
    await act(async () => thinking.focus());
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
        thinking,
        "high",
      );
      thinking.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" }));
    });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(selectThinking).not.toHaveBeenCalled();
    await press(thinking, { key: "Enter" });
    expect(selectThinking).toHaveBeenCalledWith({ sessionId: "one", level: "high" });
  } finally {
    await act(async () => root.unmount());
    container.remove();
    editor.remove();
    unrelated.remove();
    dialog.remove();
  }
});

it("reports an asynchronous error against its originating session after a switch", async () => {
  let reject!: (error: Error) => void;
  vi.mocked(cycleThinking).mockReturnValue(new Promise((_, fail) => (reject = fail)));
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const references = createSessionReferences();
  references.setConversation({
    type: "conversation-state",
    session: { ...session, name: "First" },
  });
  try {
    await act(async () =>
      root.render(
        <SessionReferencesProvider references={references}>
          <SessionModels key="one" session={session} connected />
        </SessionReferencesProvider>,
      ),
    );
    await press(input("session-model"), { key: "t", altKey: true });
    references.setConversation({
      type: "conversation-state",
      session: { ...session, sessionId: "two" },
      background: [{ ...session, name: "Renamed", waiting: false }],
    });
    await act(async () =>
      root.render(
        <SessionReferencesProvider references={references}>
          <SessionModels key="two" session={{ ...session, sessionId: "two" }} connected />
        </SessionReferencesProvider>,
      ),
    );
    await act(async () => reject(new Error("Cannot change thinking")));
    expect(toastForeground).toHaveBeenCalledWith(
      "Session Renamed: Cannot change thinking",
      "error",
    );
    expect(container.querySelector('[role="alert"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("discards a delayed model catalog after switching sessions", async () => {
  let resolve!: (models: Awaited<ReturnType<typeof loadModels>>) => void;
  vi.mocked(loadModels)
    .mockReturnValueOnce(new Promise((done) => (resolve = done)))
    .mockResolvedValueOnce({ scoped: [], all: [secondModel] });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<SessionModels key="one" session={session} connected />));
    await press(input("session-model"), { key: "l", ctrlKey: true });
    await act(async () =>
      root.render(
        <SessionModels
          key="two"
          session={{ ...session, sessionId: "two", model: secondModel }}
          connected
        />,
      ),
    );
    await press(input("session-model"), { key: "l", ctrlKey: true });
    await act(async () => resolve({ scoped: [firstModel], all: [firstModel] }));
    expect(document.querySelector('[role="listbox"]')?.textContent).toContain("Two (second/two)");
    expect(document.querySelector('[role="listbox"]')?.textContent).not.toContain(
      "One (first/one)",
    );
    expect(loadModels).toHaveBeenLastCalledWith("two");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("does not change the model when the backend disconnects while /model is looking it up", async () => {
  let resolve!: (models: Awaited<ReturnType<typeof loadModels>>) => void;
  vi.mocked(loadModels).mockReturnValueOnce(new Promise((done) => (resolve = done)));
  vi.mocked(selectModel).mockClear();
  const controls = createRef<SessionControls>();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(<SessionModels session={session} connected controlRef={controls} />),
    );
    let result!: Promise<unknown>;
    await act(async () => {
      result = controls
        .current!.execute("one", "model", "two", () => true)
        .catch((failure: unknown) => failure);
    });
    await act(async () =>
      root.render(<SessionModels session={session} connected={false} controlRef={controls} />),
    );
    await act(async () => resolve({ scoped: [], all: [secondModel] }));
    expect(await result).toBeInstanceOf(Error);
    expect(selectModel).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("updates the model input when the session model changes externally", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<SessionModels session={session} connected />));
    await act(async () =>
      root.render(<SessionModels session={{ ...session, model: secondModel }} connected />),
    );
    expect(input("session-model").value).toContain("Two (second/two)");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("filters models when typing into the closed control", async () => {
  vi.mocked(loadModels).mockResolvedValue({ all: [firstModel, secondModel], scoped: [] });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<SessionModels session={session} connected />));
    const model = input("session-model");
    await act(async () => model.focus());
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
        model,
        "second",
      );
      model.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" }));
    });
    expect(model.value).toBe("second");
    expect(document.querySelector('[role="listbox"]')?.textContent).toContain("Two (second/two)");
    expect(document.querySelector('[role="listbox"]')?.textContent).not.toContain(
      "One (first/one)",
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
