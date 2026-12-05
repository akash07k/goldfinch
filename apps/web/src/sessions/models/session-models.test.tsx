// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";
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
import { SessionModels } from "./session-models";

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
    expect(model.disabled).toBe(false);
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
    expect(thinking.disabled).toBe(false);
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

