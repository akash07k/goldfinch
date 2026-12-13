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

it("announces when there is nothing to stop", async () => {
  await renderReady();
  const shortcut = new KeyboardEvent("keydown", {
    key: "Escape",
    shiftKey: true,
    cancelable: true,
    bubbles: true,
  });
  await act(async () => document.dispatchEvent(shortcut));
  expect(shortcut.defaultPrevented).toBe(true);
  expect(stopConversation).not.toHaveBeenCalled();
  expect(announceForeground).toHaveBeenCalledWith("Nothing to stop.");
  expect(document.body.textContent).not.toContain("Conversation ready.");
  expect([...document.querySelectorAll("button")].some((item) => item.textContent === "Stop")).toBe(
    false,
  );
});

it("reports unavailable state instead of claiming there is nothing to stop", async () => {
  vi.mocked(loadConversationSelection).mockResolvedValue(null);
  await render();
  await act(async () =>
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", shiftKey: true })),
  );
  expect(stopConversation).not.toHaveBeenCalled();
  expect(announceForeground).toHaveBeenCalledWith("Conversation state is unavailable.");
});

it("reports disconnection instead of claiming there is nothing to stop", async () => {
  await renderReady();
  await act(async () =>
    root?.render(<ConversationView connected={false} session={readySession} />),
  );
  await act(async () =>
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", shiftKey: true })),
  );
  expect(stopConversation).not.toHaveBeenCalled();
  expect(announceForeground).toHaveBeenCalledWith("Cannot stop while disconnected.");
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

it("returns focus to the composer when work starts with Send focused", async () => {
  const editor = await renderReady();
  const send = [...document.querySelectorAll("button")].find((item) => item.textContent === "Send");
  if (!send) throw new Error("Send button not found");
  send.focus();
  await act(async () =>
    root?.render(
      <ConversationView connected session={{ ...readySession, idle: false }} sendKey="enter" />,
    ),
  );
  expect(document.activeElement).toBe(editor);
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

it("shows pending messages as queues, preserving duplicate text", async () => {
  await renderReady();
  await act(async () =>
    root?.render(
      <ConversationView
        connected
        session={{
          ...readySession,
          idle: false,
          queues: { steering: ["same", "same"], followUp: ["later"] },
        }}
      />,
    ),
  );
  const queue = document.querySelector('[aria-label="Queued messages"]');
  if (!queue) throw new Error("Missing queued messages");
  expect([...queue.querySelectorAll("li")].map((item) => item.textContent).join(",")).toBe(
    "same,same,later",
  );
  expect(queue.textContent).toContain("Queued steering");
  expect(queue.textContent).toContain("Queued follow-up");
  expect(queue.querySelectorAll("section")).toHaveLength(0);
  const lists = [...queue.querySelectorAll("ul")];
  expect(
    lists.map(
      (list) => document.getElementById(list.getAttribute("aria-labelledby") ?? "")?.textContent,
    ),
  ).toEqual(["Queued steering", "Queued follow-up"]);
});

it("clears and saves the draft only after an accepted Enter send", async () => {
  let accept!: () => void;
  vi.mocked(sendConversation).mockReturnValue(
    new Promise<void>((resolve) => {
      accept = resolve;
    }),
  );
  const editor = await renderReady();
  const descriptionId = editor.getAttribute("aria-describedby");
  const description = descriptionId ? document.getElementById(descriptionId) : null;
  const shortcutDescription = description?.textContent;
  const event = await press(editor, {});
  expect(event.defaultPrevented).toBe(true);
  expect(sendConversation).toHaveBeenCalledWith({ sessionId: "session", text: "unsent text" });
  expect(editor.value).toBe("unsent text");
  expect(description?.textContent).toBe(shortcutDescription);
  await press(editor, { repeat: true });
  expect(sendConversation).toHaveBeenCalledTimes(1);
  await act(async () => accept());
  expect(editor.value).toBe("");
  expect(document.activeElement).toBe(editor);
  expect(root!.store.load(selection.sessionFile)?.draft).toBe("");
});

it("pauses editing and acknowledges Quit only after the latest draft is saved", async () => {
  const editor = await renderReady();
  const reply = vi.fn().mockResolvedValue(undefined);
  const dispose = installQuitDraftBridge(reply);
  try {
    await edit(editor, "first");
    await edit(editor, "latest");
    await act(async () => {
      window.dispatchEvent(new CustomEvent("goldfinch:prepare-quit", { detail: "1" }));
    });
    expect(editor.readOnly).toBe(true);
    expect(reply).toHaveBeenCalledWith("1", null, []);
    expect(root!.store.load(selection.sessionFile)?.draft).toBe("latest");
    await edit(editor, "should not replace the draft");
    expect(editor.value).toBe("latest");
    await press(editor, {});
    expect(sendConversation).not.toHaveBeenCalled();
    await act(async () => {
      window.dispatchEvent(new CustomEvent("goldfinch:release-quit", { detail: "1" }));
    });
    expect(editor.readOnly).toBe(false);
    expect(editor.value).toBe("latest");
  } finally {
    dispose();
  }
});

it("acknowledges Quit without saving when no editor is open", async () => {
  const reply = vi.fn().mockResolvedValue(undefined);
  const dispose = installQuitDraftBridge(reply);
  try {
    await act(async () => {
      window.dispatchEvent(new CustomEvent("goldfinch:prepare-quit", { detail: "1" }));
    });
    expect(reply).toHaveBeenCalledWith("1", null, []);
    await act(async () => {
      window.dispatchEvent(new CustomEvent("goldfinch:release-quit", { detail: "1" }));
    });
  } finally {
    dispose();
  }
});

it("rejects a failed draft save and ignores an earlier canceled Quit request", async () => {
  const editor = await renderReady();
  vi.spyOn(root!.storage, "setItem").mockImplementation(() => {
    throw new Error("Disk unavailable");
  });
  const reply = vi.fn().mockResolvedValue(undefined);
  const dispose = installQuitDraftBridge(reply);
  try {
    await edit(editor, "unsaved");
    await act(async () => {
      window.dispatchEvent(new CustomEvent("goldfinch:prepare-quit", { detail: "1" }));
      window.dispatchEvent(new CustomEvent("goldfinch:release-quit", { detail: "1" }));
      window.dispatchEvent(new CustomEvent("goldfinch:prepare-quit", { detail: "2" }));
    });
    expect(reply).toHaveBeenCalledOnce();
    expect(reply).toHaveBeenCalledWith("2", "Disk unavailable", []);
    expect(document.body.textContent).toContain("Draft not saved");
    await act(async () => {
      window.dispatchEvent(new CustomEvent("goldfinch:release-quit", { detail: "2" }));
    });
    expect(editor.readOnly).toBe(false);
    expect(editor.value).toBe("unsaved");
  } finally {
    dispose();
  }
});

it("saves a send accepted during Quit before acknowledging final settlement", async () => {
  let accept!: () => void;
  vi.mocked(sendConversation).mockReturnValue(new Promise<void>((resolve) => (accept = resolve)));
  const editor = await renderReady();
  const reply = vi.fn().mockResolvedValue(undefined);
  const dispose = installQuitDraftBridge(reply);
  try {
    await press(editor, {});
    await act(async () => {
      window.dispatchEvent(new CustomEvent("goldfinch:prepare-quit", { detail: "1" }));
    });
    expect(reply).toHaveBeenCalledWith("1", null, []);
    await act(async () => accept());
    expect(root!.store.load(selection.sessionFile)?.draft).toBe("");
    await act(async () => {
      window.dispatchEvent(new CustomEvent("goldfinch:settle-quit", { detail: "2" }));
    });
    expect(reply).toHaveBeenCalledWith("2", null, []);
    await act(async () => {
      window.dispatchEvent(new CustomEvent("goldfinch:release-quit", { detail: "1" }));
    });
  } finally {
    dispose();
  }
});

it("acknowledges Quit while a send is waiting in preflight", async () => {
  let accept!: () => void;
  vi.mocked(sendConversation).mockReturnValue(new Promise<void>((resolve) => (accept = resolve)));
  const editor = await renderReady();
  const reply = vi.fn().mockResolvedValue(undefined);
  const dispose = installQuitDraftBridge(reply);
  try {
    await press(editor, {});
    await act(async () => {
      window.dispatchEvent(new CustomEvent("goldfinch:prepare-quit", { detail: "1" }));
    });
    expect(reply).toHaveBeenCalledWith("1", null, []);
    expect(stopConversation).not.toHaveBeenCalled();
  } finally {
    await act(async () => {
      window.dispatchEvent(new CustomEvent("goldfinch:release-quit", { detail: "1" }));
      accept();
    });
    dispose();
  }
});

it("preserves edits made while sending and retains a rejected draft", async () => {
  let accept!: () => void;
  vi.mocked(sendConversation)
    .mockReturnValueOnce(
      new Promise<void>((resolve) => {
        accept = resolve;
      }),
    )
    .mockRejectedValueOnce(new Error("No model configured"));
  const editor = await renderReady();
  await press(editor, {});
  await edit(editor, "a new draft");
  await act(async () => accept());
  expect(editor.value).toBe("a new draft");
  await press(editor, {});
  expect(editor.value).toBe("a new draft");
  expect(document.body.textContent).toContain("No model configured");
});

it("returns focus to the composer when Send is clicked", async () => {
  vi.mocked(sendConversation).mockResolvedValue();
  const editor = await renderReady();
  const button = [...document.querySelectorAll("button")].find(
    (item) => item.textContent === "Send",
  );
  if (!button) throw new Error("Send button not found");
  expect(button.getAttribute("aria-keyshortcuts")).toBe("Enter");
  button.focus();
  await act(async () => button.click());
  expect(sendConversation).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(editor);
});

it("honors the configured shortcut, IME and busy-send behavior", async () => {
  vi.mocked(sendConversation).mockResolvedValue();
  const editor = await renderReady("ctrl-enter");
  expect(
    [...document.querySelectorAll("button")]
      .find((item) => item.textContent === "Send")
      ?.getAttribute("aria-keyshortcuts"),
  ).toBe("Control+Enter");
  expect(
    [...document.querySelectorAll("button")]
      .find((item) => item.textContent === "New session")
      ?.getAttribute("aria-keyshortcuts"),
  ).toBe("Control+N");
  expect((await press(editor, {})).defaultPrevented).toBe(false);
  expect((await press(editor, { shiftKey: true })).defaultPrevented).toBe(false);
  expect((await press(editor, { ctrlKey: true, isComposing: true })).defaultPrevented).toBe(false);
  expect((await press(editor, { ctrlKey: true, keyCode: 229 })).defaultPrevented).toBe(false);
  expect(sendConversation).not.toHaveBeenCalled();
  expect((await press(editor, { ctrlKey: true })).defaultPrevented).toBe(true);
  expect(sendConversation).toHaveBeenCalledOnce();

  await edit(editor, "keep while busy");
  await act(async () =>
    root?.render(
      <ConversationView connected session={{ ...readySession, idle: false }} sendKey="enter" />,
    ),
  );
  expect(document.getElementById("conversation-draft-description")?.textContent).toBe(
    "Enter sends, or accepts the highlighted suggestion.",
  );
  expect((await press(editor, {})).defaultPrevented).toBe(true);
  expect(editor.value).toBe("keep while busy");
  expect(editor.readOnly).toBe(false);
  expect(sendConversation).toHaveBeenCalledOnce();
  expect(document.body.textContent).toContain("busy");
  expect(announceForeground).toHaveBeenLastCalledWith(
    "The conversation is busy. Your draft is kept.",
  );
  await act(async () =>
    root?.render(
      <ConversationView
        connected
        session={{
          ...readySession,
          inputs: [
            {
              sessionId: "session",
              id: "input",
              method: "confirm",
              title: "Continue?",
              message: "Proceed?",
            },
          ],
        }}
        sendKey="enter"
      />,
    ),
  );
  await press(editor, {});
  expect(sendConversation).toHaveBeenCalledOnce();
  expect(announceForeground).toHaveBeenLastCalledWith(
    "The conversation is busy. Your draft is kept.",
  );
  await act(async () =>
    root?.render(<ConversationView connected={false} session={readySession} sendKey="enter" />),
  );
  expect((await press(editor, {})).defaultPrevented).toBe(true);
  expect(editor.value).toBe("keep while busy");
  expect(sendConversation).toHaveBeenCalledOnce();
  expect(document.body.textContent).toContain("Disconnected");
  expect(announceForeground).toHaveBeenLastCalledWith("Disconnected. Your draft is kept.");
});
