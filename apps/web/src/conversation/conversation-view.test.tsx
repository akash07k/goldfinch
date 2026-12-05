// @vitest-environment happy-dom
import { act } from "react";
import { createDraftRoot as createRoot, type DraftTestRoot } from "../test-support/draft-root";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import {
  loadConversationSelection,
  loadSessionVisits,
  openConversation,
  sendConversation,
  stopConversation,
} from "./conversation";
import { ConversationView } from "./conversation-view";
import { announceForeground } from "../feedback/foreground-announcement";
import { toastForeground } from "../feedback/foreground-toast";
import { chooseWorkingDirectory } from "../platform/platform";
import { installQuitDraftBridge } from "../platform/quit-draft";
import { createLocalDrafts } from "../composer/draft/local-drafts";
vi.mock("../../../desktop/src-tauri/bootstrap/local-editor-quit.js", () => ({
  finishLocalEditorQuit: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("./conversation", () => ({
  loadConversationSelection: vi.fn(),
  loadSessionVisits: vi.fn(),
  openConversation: vi.fn(),
  sendConversation: vi.fn(),
  stopConversation: vi.fn(),
}));
vi.mock("../platform/platform", () => ({ chooseWorkingDirectory: vi.fn() }));
vi.mock("../feedback/foreground-announcement", () => ({
  announceForeground: vi.fn(),
  isForeground: () => true,
}));
vi.mock("../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let root: DraftTestRoot | undefined;
let container: HTMLDivElement | undefined;
const selection = {
  cwd: "C:\\project",
  sessionFile: "C:\\session.jsonl",
  persistence: "persisted" as const,
  draft: "unsent text",
};

beforeEach(() => {
  vi.mocked(loadSessionVisits).mockResolvedValue([]);
});

async function render(prepare?: (root: DraftTestRoot) => void) {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container, [selection]);
  prepare?.(root);
  await act(async () => root?.render(<ConversationView session={null} connected />));
}

afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
  vi.resetAllMocks();
});

it("reports an unsent-draft lookup failure and allows retry", async () => {
  vi.mocked(loadConversationSelection).mockResolvedValue(null);
  await render((draftRoot) => {
    vi.spyOn(draftRoot.store, "listOwn").mockImplementationOnce(() => {
      throw new Error("Cannot read drafts");
    });
  });
  expect(container?.textContent).toContain("Cannot check unsent drafts: Cannot read drafts");
  expect(container?.querySelector('[role="alert"]')).toBeNull();
  expect(toastForeground).toHaveBeenCalledWith(
    "Cannot check unsent drafts: Cannot read drafts",
    "error",
  );
  const retry = [...container!.querySelectorAll("button")].find((item) =>
    item.textContent?.includes("Retry checking drafts"),
  );
  if (!retry) throw new Error("Missing draft retry");
  await act(async () => retry.click());
  expect(container?.textContent).not.toContain("Cannot check unsent drafts");
});

it("offers only this frontend's local drafts for the selected backend", async () => {
  vi.mocked(loadConversationSelection).mockResolvedValue(selection);
  vi.mocked(openConversation).mockResolvedValue({ sessionId: "session" });
  await render((draftRoot) => {
    createLocalDrafts(draftRoot.storage, "backend", "other").save({
      ...selection,
      cwd: "C:\\other",
      sessionFile: "C:\\other.jsonl",
    });
    createLocalDrafts(draftRoot.storage, "another backend", "frontend").save({
      ...selection,
      cwd: "C:\\different-backend",
      sessionFile: "C:\\different-backend.jsonl",
    });
    draftRoot.store.save({ ...selection, cwd: "C:\\own", sessionFile: "C:\\own.jsonl" });
  });
  await vi.waitFor(() => expect(container?.textContent).toContain("Unsent draft in C:\\own."));
  expect(container?.textContent).not.toContain("C:\\other");
  expect(container?.textContent).not.toContain("C:\\different-backend");
});

it("restores the selected conversation and keeps its draft editable", async () => {
  vi.mocked(loadConversationSelection).mockResolvedValue(selection);
  vi.mocked(openConversation).mockResolvedValue({ sessionId: "session" });
  await render();
  await vi.waitFor(() =>
    expect(openConversation).toHaveBeenCalledWith({
      cwd: selection.cwd,
      sessionFile: selection.sessionFile,
    }),
  );
  await act(async () =>
    root?.render(
      <ConversationView
        connected
        session={{
          sessionId: "session",
          cwd: selection.cwd,
          sessionFile: selection.sessionFile,
          status: "ready",
          idle: true,
          inputs: [],
          diagnostics: [],
          entries: [],
        }}
      />,
    ),
  );
  await vi.waitFor(() => expect(document.querySelector("textarea")?.value).toBe("unsent text"));
  const editor = document.querySelector("textarea");
  if (!editor) throw new Error("Draft editor not found");
  expect(editor.readOnly).toBe(false);
  const descriptor = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value");
  if (!descriptor?.set) throw new Error("Textarea value setter not found");
  await act(async () => {
    descriptor.set?.call(editor, "updated draft");
    editor.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(root!.store.load(selection.sessionFile)?.draft).toBe("updated draft");
  expect(document.body.textContent).toContain("Enter sends");
});

it("shows a retained draft when restoration fails instead of selecting another folder", async () => {
  vi.mocked(loadConversationSelection).mockResolvedValue(selection);
  vi.mocked(openConversation).mockRejectedValue(new Error("Session history is missing"));
  await render();
  await vi.waitFor(() => expect(document.body.textContent).toContain("Session history is missing"));
  expect(container?.querySelector('[role="alert"]')).toBeNull();
  expect(toastForeground).toHaveBeenCalledWith("Session history is missing", "error");
  expect(document.querySelector("textarea")?.value).toBe("unsent text");
  expect(document.querySelector("textarea")?.readOnly).toBe(true);
  expect(chooseWorkingDirectory).not.toHaveBeenCalled();
});

it("opens the folder chosen on first use and reports an opening failure", async () => {
  async function chooseAndStart() {
    for (const name of ["Browse...", "Start"]) {
      const action = [...document.querySelectorAll("button")].find(
        (item) => item.textContent === name,
      );
      if (!action) throw new Error(`Missing ${name} action`);
      await act(async () => action.click());
    }
  }
  vi.mocked(loadConversationSelection).mockResolvedValueOnce(null).mockResolvedValueOnce(selection);
  vi.mocked(chooseWorkingDirectory).mockResolvedValue(selection.cwd);
  vi.mocked(openConversation).mockResolvedValue({ sessionId: "session" });
  await render();
  await vi.waitFor(() => expect(document.body.textContent).toContain("New session"));
  const button = document.querySelector<HTMLButtonElement>("#new-session");
  if (!button) throw new Error("Folder chooser not found");
  expect(button.closest('[role="toolbar"]')?.getAttribute("aria-label")).toBe("Session actions");
  await act(async () => button.click());
  await chooseAndStart();
  expect(openConversation).toHaveBeenCalledWith({ cwd: selection.cwd });
  await act(async () => root?.unmount());
  container?.remove();
  vi.mocked(loadConversationSelection).mockResolvedValue(null);
  vi.mocked(openConversation).mockRejectedValue(new Error("Open failed"));
  await render();
  const retry = document.querySelector<HTMLButtonElement>("#new-session");
  if (!retry) throw new Error("Folder chooser not found");
  await act(async () => retry.click());
  await chooseAndStart();
  expect(container?.textContent).toContain("Open failed");
  expect(container?.querySelector('[role="alert"]')).toBeNull();
  expect(toastForeground).toHaveBeenCalledWith(expect.stringContaining("Open failed"), "error");
});

it("does not restore twice when React remounts the initial effect", async () => {
  let finish!: (value: typeof selection) => void;
  const first = new Promise<typeof selection>((resolve) => {
    finish = resolve;
  });
  vi.mocked(loadConversationSelection).mockReturnValueOnce(first).mockResolvedValue(selection);
  vi.mocked(openConversation).mockResolvedValue({ sessionId: "session" });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container, [selection], true);
  await act(async () => root?.render(<ConversationView session={null} connected />));
  await vi.waitFor(() => expect(openConversation).toHaveBeenCalledTimes(1));
  await act(async () => finish(selection));
  expect(openConversation).toHaveBeenCalledTimes(1);
});

it("stops active work with Shift+Escape without sending duplicate requests", async () => {
  let finish!: () => void;
  vi.mocked(stopConversation).mockReturnValue(
    new Promise<void>((resolve) => {
      finish = resolve;
    }),
  );
  await renderReady("enter", false);
  for (const options of [{ isComposing: true }, { keyCode: 229 }]) {
    const composing = new KeyboardEvent("keydown", {
      key: "Escape",
      shiftKey: true,
      cancelable: true,
      bubbles: true,
      ...options,
    });
    await act(async () => document.dispatchEvent(composing));
    expect(composing.defaultPrevented).toBe(false);
    expect(stopConversation).not.toHaveBeenCalled();
  }
  const shortcut = new KeyboardEvent("keydown", {
    key: "Escape",
    shiftKey: true,
    cancelable: true,
    bubbles: true,
  });
  const dialogEscape = vi.fn();
  document.addEventListener("keydown", dialogEscape);
  await act(async () => document.dispatchEvent(shortcut));
  document.removeEventListener("keydown", dialogEscape);
  expect(shortcut.defaultPrevented).toBe(true);
  expect(dialogEscape).not.toHaveBeenCalled();
  expect(stopConversation).toHaveBeenCalledWith("session");
  expect(document.body.textContent).toContain("Stopping");
  await act(async () =>
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", shiftKey: true })),
  );
  expect(stopConversation).toHaveBeenCalledOnce();
  await act(async () => finish());
});

it("does not intercept the shortcut when the session is idle", async () => {
  await renderReady();
  const shortcut = new KeyboardEvent("keydown", {
    key: "Escape",
    shiftKey: true,
    cancelable: true,
    bubbles: true,
  });
  await act(async () => document.dispatchEvent(shortcut));
  expect(shortcut.defaultPrevented).toBe(false);
  expect(stopConversation).not.toHaveBeenCalled();
  expect(document.body.textContent).not.toContain("Conversation ready.");
  expect([...document.querySelectorAll("button")].some((item) => item.textContent === "Stop")).toBe(
    false,
  );
});

it("returns focus to the composer when active work ends with Stop focused", async () => {
  const editor = await renderReady("enter", false);
  const stop = [...document.querySelectorAll("button")].find((item) => item.textContent === "Stop");
  if (!stop) throw new Error("Stop button not found");
  stop.focus();
  await act(async () =>
    root?.render(<ConversationView connected session={readySession} sendKey="enter" />),
  );
  expect(document.activeElement).toBe(editor);
  expect([...document.querySelectorAll("button")].some((item) => item.textContent === "Stop")).toBe(
    false,
  );
});

it("reports a Stop failure and allows retry", async () => {
  vi.mocked(stopConversation).mockRejectedValueOnce(new Error("Stop failed")).mockResolvedValue();
  await renderReady("enter", false);
  const stop = [...document.querySelectorAll("button")].find((item) => item.textContent === "Stop");
  if (!stop) throw new Error("Stop button not found");
  stop.focus();
  await act(async () => stop.click());
  expect(document.activeElement).toBe(document.querySelector("textarea"));
  expect(document.body.textContent).toContain("Cannot stop: Stop failed");
  expect(document.querySelector('[role="alert"]')).toBeNull();
  expect(toastForeground).toHaveBeenCalledWith("Cannot stop: Stop failed", "error");
  await act(async () => stop.click());
  expect(stopConversation).toHaveBeenCalledTimes(2);
  expect(document.body.textContent).not.toContain("Cannot stop: Stop failed");
});

const readySession = {
  sessionId: "session",
  cwd: selection.cwd,
  sessionFile: selection.sessionFile,
  status: "ready" as const,
  idle: true,
  inputs: [],
  diagnostics: [],
  entries: [],
};

async function renderReady(sendKey: "enter" | "ctrl-enter" = "enter", idle = true) {
  vi.mocked(loadConversationSelection).mockResolvedValue(selection);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container, [selection]);
  await act(async () =>
    root?.render(
      <ConversationView connected session={{ ...readySession, idle }} sendKey={sendKey} />,
    ),
  );
  const editor = document.querySelector("textarea");
  if (!editor) throw new Error("Draft editor not found");
  editor.focus();
  return editor;
}

async function edit(editor: HTMLTextAreaElement, value: string) {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value");
  if (!descriptor?.set) throw new Error("Textarea value setter not found");
  await act(async () => {
    descriptor.set?.call(editor, value);
    editor.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function press(editor: HTMLTextAreaElement, options: KeyboardEventInit) {
  const event = new KeyboardEvent("keydown", {
    key: "Enter",
    bubbles: true,
    cancelable: true,
    ...options,
  });
  await act(async () => editor.dispatchEvent(event));
  return event;
}

