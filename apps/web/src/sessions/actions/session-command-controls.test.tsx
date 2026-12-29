// @vitest-environment happy-dom
import { act, useRef } from "react";
import { createDraftRoot as createRoot, type DraftTestRoot } from "../../test-support/draft-root";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { ConversationState } from "contracts";
import {
  loadModels,
  selectModel,
  selectThinking,
  sendConversation,
  stopConversation,
} from "../../conversation/conversation";
import { ConversationDraft } from "../../composer/conversation-draft";
import { toastForeground } from "../../feedback/foreground-toast";
import { installQuitDraftBridge } from "../../platform/quit-draft";
import { SessionModels, type SessionControls } from "../models/session-models";

vi.mock("../../extensions/extension-editor-api", () => ({
  claimEditorAction: vi.fn(),
  acknowledgeEditorAction: vi.fn(),
}));
vi.mock("../../../../desktop/src-tauri/bootstrap/local-editor-quit.js", () => ({
  finishLocalEditorQuit: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../../conversation/conversation", () => ({
  acknowledgeQueueRecall: vi.fn(),
  cycleThinking: vi.fn(),
  loadModels: vi.fn(),
  loadSessionHistory: vi.fn(),
  navigateSessionHistory: vi.fn(),
  recallConversationQueues: vi.fn(),
  selectModel: vi.fn(),
  selectThinking: vi.fn(),
  sendConversation: vi.fn(),
  stopConversation: vi.fn(),
  stopConversationForHistory: vi.fn(),
}));
vi.mock("../../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
vi.mock("../../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const selection = {
  cwd: "C:\\project",
  sessionFile: "C:\\session.jsonl",
  persistence: "persisted" as const,
  draft: "",
};
const session: NonNullable<ConversationState["session"]> = {
  sessionId: "session",
  cwd: selection.cwd,
  sessionFile: selection.sessionFile,
  status: "ready",
  idle: true,
  thinkingLevel: "low",
  thinkingLevels: ["off", "low", "high"],
  inputs: [],
  diagnostics: [],
  entries: [],
};
let root: DraftTestRoot | undefined;
let container: HTMLDivElement | undefined;

function Harness({ controlsSession = session }: { controlsSession?: typeof session }) {
  const controls = useRef<SessionControls>(null);
  return (
    <>
      <ConversationDraft
        selection={selection}
        active
        editable
        session={session}
        connected
        sendKey="enter"
        switching={false}
        registerSwitchDraft={() => () => {}}
        isSwitchPaused={() => false}
        onSessionControl={(id, control, argument, canPresent) =>
          control !== "model" && control !== "thinking"
            ? false
            : argument
              ? (controls.current?.execute(id, control, argument, canPresent) ?? false)
              : (controls.current?.open(id, control) ?? false)
        }
      />
      <SessionModels
        key={controlsSession.sessionId}
        session={controlsSession}
        connected
        controlRef={controls}
      />
    </>
  );
}

async function render(controlsSession = session) {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container, [selection]);
  await act(async () => root?.render(<Harness controlsSession={controlsSession} />));
}

async function submit(text: string) {
  const editor = container?.querySelector("textarea");
  if (!editor) throw new Error("Missing editor");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
      editor,
      text,
    );
    editor.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () =>
    editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
  );
  return editor;
}

beforeEach(() => {
  vi.mocked(loadModels).mockResolvedValue({ all: [], scoped: [] });
});

afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
  container = undefined;
  root = undefined;
  vi.resetAllMocks();
});

it.each(["model", "thinking"] as const)(
  "opens the current session's %s control without sending the command",
  async (control) => {
    await render();
    const editor = await submit(`/${control}`);
    const input = document.getElementById(`session-${control}`);
    expect(editor.value).toBe("");
    if (control === "model") expect(document.activeElement).toBe(input);
    else {
      expect(input).toBeInstanceOf(HTMLButtonElement);
      expect(
        document.activeElement === input ||
          document.activeElement?.getAttribute("role") === "option",
      ).toBe(true);
    }
    expect(input?.getAttribute("aria-expanded")).toBe("true");
    expect(sendConversation).not.toHaveBeenCalled();
    if (control === "model") expect(loadModels).toHaveBeenCalledWith("session");
  },
);

it("keeps the command when the controls belong to a different session", async () => {
  await render({ ...session, sessionId: "other" });
  const editor = await submit("/model");
  expect(editor.value).toBe("/model");
  expect(container?.textContent).toContain("Session controls are unavailable");
  expect(toastForeground).toHaveBeenCalledExactlyOnceWith(
    "Session controls are unavailable. Your draft is kept.",
    "error",
  );
  expect(container?.querySelector('[role="alert"]')).toBeNull();
  expect(sendConversation).not.toHaveBeenCalled();
});

it("keeps the thinking command when the model offers no thinking levels", async () => {
  await render({ ...session, thinkingLevels: [] });
  const editor = await submit("/thinking");
  expect(editor.value).toBe("/thinking");
  expect(container?.textContent).toContain("Session controls are unavailable");
  expect(sendConversation).not.toHaveBeenCalled();
});

it("does not open a control while a modal is present", async () => {
  await render();
  const dialog = document.createElement("div");
  dialog.setAttribute("role", "dialog");
  document.body.append(dialog);
  try {
    const editor = await submit("/model");
    expect(editor.value).toBe("/model");
    expect(container?.textContent).toContain("Session controls are unavailable");
    expect(loadModels).not.toHaveBeenCalled();
  } finally {
    dialog.remove();
  }
});

it("does not submit a command during IME composition", async () => {
  await render();
  const editor = container?.querySelector("textarea");
  if (!editor) throw new Error("Missing editor");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
      editor,
      "/model",
    );
    editor.dispatchEvent(new Event("input", { bubbles: true }));
    editor.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, isComposing: true }),
    );
  });
  expect(editor.value).toBe("/model");
  expect(loadModels).not.toHaveBeenCalled();
  expect(sendConversation).not.toHaveBeenCalled();
});

it("selects a model from the control opened by the command", async () => {
  vi.mocked(loadModels).mockResolvedValue({
    all: [{ provider: "fixture", id: "model", name: "Model" }],
    scoped: [],
  });
  vi.mocked(selectModel).mockResolvedValue();
  await render();
  await submit("/model");
  const input = document.getElementById("session-model");
  if (!(input instanceof HTMLInputElement)) throw new Error("Missing model control");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
      input,
      "fixture",
    );
    input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" }));
  });
  await act(async () =>
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
  );
  expect(selectModel).toHaveBeenCalledWith({
    sessionId: "session",
    provider: "fixture",
    id: "model",
  });
});

it("selects a thinking level from the control opened by the command", async () => {
  vi.mocked(selectThinking).mockResolvedValue("high");
  await render();
  await submit("/thinking");
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
    (item) => item.textContent === "high",
  );
  if (!option) throw new Error("Missing high thinking option");
  await act(async () => option.focus());
  await act(async () =>
    option.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
  );
  expect(selectThinking).toHaveBeenCalledWith({ sessionId: "session", level: "high" });
});

it("selects a thinking level directly, case-insensitively", async () => {
  vi.mocked(selectThinking).mockResolvedValue("high");
  await render();
  const editor = await submit("/thinking HIGH");
  expect(selectThinking).toHaveBeenCalledWith({ sessionId: "session", level: "high" });
  expect(editor.value).toBe("");
  expect(sendConversation).not.toHaveBeenCalled();
});

it("retains an invalid thinking command and explains available levels", async () => {
  await render();
  const editor = await submit("/thinking enormous");
  expect(editor.value).toBe("/thinking enormous");
  expect(container?.textContent).toContain('Unknown thinking level "enormous"');
  expect(container?.textContent).toContain("off, low, high");
  expect(selectThinking).not.toHaveBeenCalled();
});

it("selects an exact scoped model without opening the picker", async () => {
  const model = { provider: "fixture", id: "model", name: "Model" };
  vi.mocked(loadModels).mockResolvedValue({ all: [model], scoped: [model] });
  vi.mocked(selectModel).mockResolvedValue();
  await render();
  const editor = await submit("/model FIXTURE/model");
  expect(selectModel).toHaveBeenCalledWith({
    sessionId: "session",
    provider: "fixture",
    id: "model",
  });
  expect(editor.value).toBe("");
  expect(document.getElementById("session-model")?.getAttribute("aria-expanded")).toBe("false");
});

it("does not directly select an exact model outside the active scope", async () => {
  const scoped = { provider: "first", id: "one", name: "One" };
  const outside = { provider: "second", id: "two", name: "Two" };
  vi.mocked(loadModels).mockResolvedValue({ all: [scoped, outside], scoped: [scoped] });
  await render();
  await submit("/model second/two");
  expect(selectModel).not.toHaveBeenCalled();
  expect(document.getElementById("session-model")?.getAttribute("aria-expanded")).toBe("true");
  expect(document.querySelector('[role="listbox"]')?.textContent).not.toContain("Two");
});

it("opens a filtered picker when the model search is not an exact match", async () => {
  vi.mocked(loadModels).mockResolvedValue({
    all: [
      { provider: "fixture", id: "alpha", name: "Alpha" },
      { provider: "fixture", id: "beta", name: "Beta" },
    ],
    scoped: [],
  });
  await render();
  const editor = await submit("/model alp");
  const input = document.getElementById("session-model");
  if (!(input instanceof HTMLInputElement)) throw new Error("Missing model control");
  expect(input.value).toBe("alp");
  expect(input.getAttribute("aria-expanded")).toBe("true");
  expect(document.activeElement).toBe(input);
  expect(document.querySelector('[role="listbox"]')?.textContent).toContain("Alpha");
  expect(document.querySelector('[role="listbox"]')?.textContent).not.toContain("Beta");
  expect(loadModels).toHaveBeenCalledOnce();
  expect(selectModel).not.toHaveBeenCalled();
  expect(editor.value).toBe("");
});

it("does not apply an asynchronous model lookup after the controls switch sessions", async () => {
  let resolve!: (models: Awaited<ReturnType<typeof loadModels>>) => void;
  vi.mocked(loadModels).mockReturnValue(new Promise((done) => (resolve = done)));
  await render();
  const editor = await submit("/model fixture/model");
  await act(async () =>
    root?.render(<Harness controlsSession={{ ...session, sessionId: "other" }} />),
  );
  await act(async () =>
    resolve({
      all: [{ provider: "fixture", id: "model", name: "Model" }],
      scoped: [],
    }),
  );
  expect(selectModel).not.toHaveBeenCalled();
  expect(editor.value).toBe("/model fixture/model");
  expect(container?.textContent).toContain("no longer available");
});

it("does not choose an ambiguous bare model ID across providers", async () => {
  vi.mocked(loadModels).mockResolvedValue({
    all: [
      { provider: "first", id: "shared", name: "First" },
      { provider: "second", id: "shared", name: "Second" },
    ],
    scoped: [],
  });
  await render();
  await submit("/model shared");
  expect(selectModel).not.toHaveBeenCalled();
  expect(document.querySelector('[role="listbox"]')?.textContent).toContain("first/shared");
  expect(document.querySelector('[role="listbox"]')?.textContent).toContain("second/shared");
});

it("prefers the longest provider prefix when model IDs contain slashes", async () => {
  vi.mocked(loadModels).mockResolvedValue({
    all: [
      { provider: "first", id: "nested/name", name: "One" },
      { provider: "first/nested", id: "name", name: "Two" },
      { provider: "third", id: "first/nested/name", name: "Three" },
    ],
    scoped: [],
  });
  vi.mocked(selectModel).mockResolvedValue();
  await render();
  await submit("/model first/nested / name");
  expect(selectModel).toHaveBeenCalledWith({
    sessionId: "session",
    provider: "first/nested",
    id: "name",
  });
});

it("retains a failed change and warns that its result may need checking", async () => {
  vi.mocked(selectThinking).mockRejectedValue(new Error("Connection lost"));
  await render();
  const editor = await submit("/thinking high");
  expect(editor.value).toBe("/thinking high");
  expect(container?.textContent).toContain("Connection lost");
  expect(container?.textContent).toContain("Check the session setting before retrying");
});

it("does not clear a newer draft when a control change finishes", async () => {
  let resolve!: (level: "high") => void;
  vi.mocked(selectThinking).mockReturnValue(new Promise((done) => (resolve = done)));
  await render();
  const editor = await submit("/thinking high");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
      editor,
      "new draft",
    );
    editor.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => resolve("high"));
  expect(editor.value).toBe("new draft");
});

it("does not open a delayed filtered picker over a newer draft", async () => {
  let resolve!: (models: Awaited<ReturnType<typeof loadModels>>) => void;
  vi.mocked(loadModels).mockReturnValue(new Promise((done) => (resolve = done)));
  await render();
  const editor = await submit("/model alp");
  await act(async () => {
    editor.focus();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
      editor,
      "new draft",
    );
    editor.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () =>
    resolve({ all: [{ provider: "fixture", id: "alpha", name: "Alpha" }], scoped: [] }),
  );
  expect(editor.value).toBe("new draft");
  expect(document.activeElement).toBe(editor);
  expect(document.getElementById("session-model")?.getAttribute("aria-expanded")).toBe("false");
  expect(container?.textContent).toContain("draft changed before the model picker opened");
});

it("waits for a control change during Quit without stopping the conversation", async () => {
  let resolve!: (level: "high") => void;
  vi.mocked(selectThinking).mockReturnValue(new Promise((done) => (resolve = done)));
  const reply = vi.fn().mockResolvedValue(undefined);
  const uninstall = installQuitDraftBridge(reply);
  try {
    await render();
    const editor = await submit("/thinking high");
    await act(async () =>
      window.dispatchEvent(new CustomEvent("goldfinch:prepare-quit", { detail: "prepare" })),
    );
    await vi.waitFor(() => expect(reply).toHaveBeenCalledWith("prepare", null, []));
    await act(async () =>
      window.dispatchEvent(new CustomEvent("goldfinch:settle-quit", { detail: "settle" })),
    );
    expect(stopConversation).not.toHaveBeenCalled();
    expect(reply).not.toHaveBeenCalledWith("settle", null, []);
    await act(async () => resolve("high"));
    await vi.waitFor(() => expect(reply).toHaveBeenCalledWith("settle", null, []));
    expect(editor.value).toBe("");
  } finally {
    uninstall();
  }
});
