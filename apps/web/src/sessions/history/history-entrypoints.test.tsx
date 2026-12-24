// @vitest-environment happy-dom
import { act } from "react";
import { createDraftRoot as createRoot, type DraftTestRoot } from "../../test-support/draft-root";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { ConversationState, SessionHistory } from "contracts";
import {
  acknowledgeQueueRecall,
  loadSessionHistory,
  navigateSessionHistory,
  sendConversation,
  stopConversationForHistory,
} from "../../conversation/conversation";
import { ConversationDraft } from "../../composer/conversation-draft";
import { announceForeground } from "../../feedback/foreground-announcement";
import { toastForeground } from "../../feedback/foreground-toast";
import { createSessionReferences } from "../session-references";
import { SessionReferencesProvider } from "../session-references-provider";
import { setRemoteController, setRemoteMode } from "../../platform/http";

vi.mock("../../conversation/conversation", () => ({
  acknowledgeQueueRecall: vi.fn(),
  claimQueueRecall: vi.fn(async () => "claimed"),
  loadSessionHistory: vi.fn(),
  navigateSessionHistory: vi.fn(),
  recallConversationQueues: vi.fn(),
  sendConversation: vi.fn(),
  stopConversation: vi.fn(),
  stopConversationForHistory: vi.fn(),
}));
vi.mock("../../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
vi.mock("../../feedback/foreground-toast", () => ({ toastForeground: vi.fn(() => true) }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

type Session = NonNullable<ConversationState["session"]>;
const selection = {
  cwd: "C:\\project",
  sessionFile: "C:\\session.jsonl",
  persistence: "persisted" as const,
  draft: "unsent draft",
};
const ready: Session = {
  sessionId: "session",
  cwd: selection.cwd,
  sessionFile: selection.sessionFile,
  status: "ready",
  activity: "idle",
  idle: true,
  inputs: [],
  diagnostics: [],
  entries: [],
  recalls: [],
};
const history: SessionHistory = {
  sessionId: "session",
  leafId: "answer",
  latestUserMessageId: "question",
  entries: [
    {
      id: "question",
      parentId: null,
      label: "user: Earlier",
      restoresText: true,
      searchText: "user Earlier",
      filters: ["default", "no-tools", "user-only", "all"],
    },
    {
      id: "answer",
      parentId: "question",
      label: "assistant: Answer",
      restoresText: false,
      searchText: "assistant Answer",
      filters: ["default", "no-tools", "all"],
    },
  ],
};
let root: DraftTestRoot | undefined;
let container: HTMLDivElement | undefined;
let references = createSessionReferences();

async function render(session = ready, editLatestKey?: "alt-up" | "ctrl-up") {
  if (!container) {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container, [selection]);
  }
  await act(async () =>
    root?.render(
      <SessionReferencesProvider references={references}>
        <ConversationDraft
          selection={selection}
          active
          editable
          session={session}
          connected
          sendKey="enter"
          editLatestKey={editLatestKey}
          switching={false}
          registerSwitchDraft={() => () => {}}
          isSwitchPaused={() => false}
        />
      </SessionReferencesProvider>,
    ),
  );
}

function editor() {
  const field = container?.querySelector("textarea");
  if (!field) throw new Error("Missing editor");
  return field;
}

async function edit(text: string) {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value");
  if (!descriptor?.set) throw new Error("Missing textarea setter");
  await act(async () => {
    descriptor.set?.call(editor(), text);
    editor().dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function shortcut(options: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", {
    key: "ArrowUp",
    altKey: true,
    shiftKey: true,
    bubbles: true,
    cancelable: true,
    ...options,
  });
  await act(async () => editor().dispatchEvent(event));
  return event;
}

async function button(label: string) {
  const element = [...document.querySelectorAll("button")].find(
    (item) => item.textContent === label,
  );
  if (!element) throw new Error(`Missing button ${label}`);
  await act(async () => element.click());
}

beforeEach(() => {
  vi.mocked(loadSessionHistory).mockResolvedValue(history);
  vi.mocked(acknowledgeQueueRecall).mockResolvedValue();
  vi.mocked(navigateSessionHistory).mockResolvedValue({
    sessionId: "session",
    status: "navigated",
    leafId: null,
    editorText: "Earlier",
  });
});

afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
  references = createSessionReferences();
  setRemoteMode(false);
  vi.resetAllMocks();
});

it("opens the current history with Alt+Shift+Up and restores focus on close", async () => {
  await render();
  editor().focus();
  const event = await shortcut();
  expect(event.defaultPrevented).toBe(true);
  expect(loadSessionHistory).toHaveBeenCalledWith("session");
  expect(document.querySelector('[role="tree"][aria-label="Session history"]')).not.toBeNull();
  expect(stopConversationForHistory).not.toHaveBeenCalled();
  await button("Close");
  expect(document.activeElement).toBe(editor());
});

it("leaves Alt+Shift+Up alone in other text fields", async () => {
  await render();
  const field = document.body.appendChild(document.createElement("input"));
  const event = new KeyboardEvent("keydown", {
    key: "ArrowUp",
    altKey: true,
    shiftKey: true,
    bubbles: true,
    cancelable: true,
  });
  await act(async () => field.dispatchEvent(event));
  field.remove();
  expect(event.defaultPrevented).toBe(false);
  expect(loadSessionHistory).not.toHaveBeenCalled();
});

it("shows a history shortcut failure in a Toast", async () => {
  vi.mocked(loadSessionHistory).mockRejectedValue(new Error("History unavailable"));
  await render();
  editor().focus();
  await shortcut({ shiftKey: false });
  expect(toastForeground).toHaveBeenCalledWith("History unavailable", "error");
  expect(announceForeground).not.toHaveBeenCalledWith("History unavailable");
});

it("retains a history shortcut failure after the session changes", async () => {
  let reject!: (error: Error) => void;
  vi.mocked(loadSessionHistory).mockReturnValue(new Promise((_, fail) => (reject = fail)));
  vi.mocked(toastForeground).mockReturnValueOnce(false).mockReturnValueOnce(true);
  references.setConversation({
    type: "conversation-state",
    session: { ...ready, name: "Original" },
  });
  await render();
  await shortcut({ shiftKey: false });
  await render({ ...ready, sessionId: "other" });
  await act(async () => reject(new Error("History unavailable")));
  references.setConversation({
    type: "conversation-state",
    session: { ...ready, sessionId: "other" },
    background: [{ ...ready, name: "Renamed", waiting: false }],
  });
  await act(async () => window.dispatchEvent(new Event("focus")));
  expect(toastForeground).toHaveBeenLastCalledWith("History unavailable Session: Renamed", "error");
  await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  expect(toastForeground).toHaveBeenCalledTimes(2);
});

it("does not use a replacement backend's name for a deferred history failure", async () => {
  setRemoteMode(true);
  setRemoteController("first");
  references.setConversation({ type: "conversation-state", session: { ...ready, name: "First" } });
  let reject!: (error: Error) => void;
  vi.mocked(loadSessionHistory).mockReturnValue(new Promise((_, fail) => (reject = fail)));
  vi.mocked(toastForeground).mockReturnValueOnce(false).mockReturnValueOnce(true);
  await render();
  await shortcut({ shiftKey: false });
  await act(async () => reject(new Error("History unavailable")));
  setRemoteController("second");
  references.setConversation({
    type: "conversation-state",
    session: { ...ready, name: "Second" },
  });
  await act(async () => window.dispatchEvent(new Event("focus")));
  expect(toastForeground).toHaveBeenLastCalledWith(
    "History unavailable Session: Unavailable session",
    "error",
  );
});

it("shows a shortcut navigation failure without replacing the draft", async () => {
  vi.mocked(navigateSessionHistory).mockRejectedValue(new Error("Navigation failed"));
  await render();
  editor().focus();
  await shortcut({ shiftKey: false });
  await button("Replace text");
  expect(toastForeground).toHaveBeenCalledWith("Navigation failed", "error");
  expect(announceForeground).not.toHaveBeenCalledWith("Navigation failed");
  expect(editor().value).toBe("unsent draft");
});

it("returns focus to history when draft replacement is canceled from the tree", async () => {
  await render();
  editor().focus();
  await shortcut();
  const entry = document.querySelector<HTMLElement>("#history-question")!;
  await act(async () => entry.click());
  expect(document.body.textContent).toContain("Replace your unsent text");
  await button("Cancel");
  await vi.waitFor(() => expect(document.activeElement?.id).toBe("history-question"));
  expect(editor().value).toBe("unsent draft");
  expect(navigateSessionHistory).not.toHaveBeenCalled();
});

it("does not override focus moved after canceling draft replacement", async () => {
  await render();
  await shortcut();
  const entry = document.querySelector<HTMLElement>("#history-question")!;
  await act(async () => entry.click());
  let restoreFocus: FrameRequestCallback | undefined;
  const frame = vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
    restoreFocus = callback;
    return 1;
  });
  try {
    await button("Cancel");
    const search = document.querySelector<HTMLInputElement>("#history-search")!;
    search.focus();
    expect(restoreFocus).toBeDefined();
    await act(async () => restoreFocus?.(0));
    expect(document.activeElement).toBe(search);
  } finally {
    frame.mockRestore();
  }
});

it("edits the latest user entry with Alt+Up after confirming the draft", async () => {
  await render();
  editor().focus();
  const event = await shortcut({ shiftKey: false });
  expect(event.defaultPrevented).toBe(true);
  expect(document.body.textContent).toContain("Replace your unsent text");
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
  expect(document.getElementById(dialog.getAttribute("aria-labelledby")!)?.textContent).toBe(
    "Replace your unsent text with historical text?",
  );
  expect(announceForeground).not.toHaveBeenCalledWith(
    expect.stringContaining("Replace your unsent text with historical text?"),
  );
  expect(document.querySelector('[role="tree"]')).toBeNull();
  await button("Replace text");
  expect(navigateSessionHistory).toHaveBeenCalledWith({
    sessionId: "session",
    targetId: "question",
    expectedLeafId: "answer",
  });
  expect(editor().value).toBe("Earlier");
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(document.activeElement).toBe(editor());
});

it("does not stop or change a draft when Alt+Up confirmation is canceled", async () => {
  await render({ ...ready, activity: "streaming", idle: false, canSend: true });
  await shortcut({ shiftKey: false });
  await button("Cancel");
  expect(editor().value).toBe("unsent draft");
  expect(stopConversationForHistory).not.toHaveBeenCalled();
  expect(navigateSessionHistory).not.toHaveBeenCalled();
});

it("reports when there is no user message to edit", async () => {
  vi.mocked(loadSessionHistory).mockResolvedValue({
    sessionId: "session",
    leafId: null,
    latestUserMessageId: null,
    entries: [],
  });
  await render();
  await shortcut({ shiftKey: false });
  expect(announceForeground).toHaveBeenCalledWith("There is no user message to edit.");
  expect(navigateSessionHistory).not.toHaveBeenCalled();
});

it("reports a user entry that is already the current leaf without replacing the draft", async () => {
  vi.mocked(loadSessionHistory).mockResolvedValue({ ...history, leafId: "question" });
  await render();
  await shortcut({ shiftKey: false });
  expect(announceForeground).toHaveBeenCalledWith("This is the current history position.");
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(editor().value).toBe("unsent draft");
  expect(navigateSessionHistory).not.toHaveBeenCalled();
});

it("ignores Alt+Up while composing, repeating, modified, or outside the editor", async () => {
  await render();
  const keys = { shiftKey: false };
  await shortcut({ ...keys, isComposing: true });
  await shortcut({ ...keys, repeat: true });
  await shortcut({ ...keys, ctrlKey: true });
  await act(async () =>
    editor().dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true })),
  );
  await shortcut(keys);
  await act(async () =>
    editor().dispatchEvent(new CompositionEvent("compositionend", { bubbles: true })),
  );
  const other = document.createElement("input");
  document.body.append(other);
  try {
    await act(async () =>
      other.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowUp", altKey: true, bubbles: true }),
      ),
    );
    expect(loadSessionHistory).not.toHaveBeenCalled();
  } finally {
    other.remove();
  }
});

it("recalls with Control+Up from an empty editor only, when that key is chosen", async () => {
  await render(ready, "ctrl-up");
  const keys = { altKey: false, shiftKey: false, ctrlKey: true };
  const moved = await shortcut(keys);
  expect(moved.defaultPrevented).toBe(false);
  await shortcut({ shiftKey: false });
  expect(loadSessionHistory).not.toHaveBeenCalled();
  await edit("");
  await shortcut(keys);
  expect(loadSessionHistory).toHaveBeenCalledOnce();
});

it("keeps recalled queue text when Alt+Up stops an active response", async () => {
  const streaming: Session = { ...ready, activity: "streaming", idle: false, canSend: true };
  vi.mocked(stopConversationForHistory).mockResolvedValue({
    ok: true,
    stopped: true,
    recallId: "receipt",
  });
  let release!: () => void;
  vi.mocked(acknowledgeQueueRecall).mockReturnValue(new Promise((resolve) => (release = resolve)));
  await render(streaming);
  await shortcut({ shiftKey: false });
  await button("Replace text");
  await render({
    ...streaming,
    activity: "idle",
    idle: true,
    recalls: [{ id: "receipt", steering: ["queued"], followUp: [], uncertain: false }],
  });
  expect(navigateSessionHistory).not.toHaveBeenCalled();
  await act(async () => release());
  expect(navigateSessionHistory).toHaveBeenCalledWith({
    sessionId: "session",
    targetId: "question",
    expectedLeafId: "answer",
  });
  expect(editor().value).toBe("queued\n\nunsent draft");
});

it("does not navigate when the latest user entry changes after Stop", async () => {
  const updated: SessionHistory = {
    ...history,
    leafId: "new",
    latestUserMessageId: "new",
    entries: [
      ...history.entries,
      {
        id: "new",
        parentId: "answer",
        label: "user: New",
        restoresText: true,
        searchText: "user New",
        filters: ["default", "no-tools", "user-only", "all"],
      },
    ],
  };
  vi.mocked(loadSessionHistory).mockResolvedValueOnce(history).mockResolvedValueOnce(updated);
  vi.mocked(stopConversationForHistory).mockResolvedValue({ ok: true, stopped: true });
  await render({ ...ready, activity: "streaming", idle: false, canSend: true });
  await shortcut({ shiftKey: false });
  await button("Replace text");
  expect(navigateSessionHistory).not.toHaveBeenCalled();
  expect(editor().value).toBe("unsent draft");
  expect(toastForeground).toHaveBeenCalledWith(
    expect.stringMatching(/History changed.*Work was stopped/),
    "error",
  );
});

it("does not navigate when the session changes while shortcut history loads", async () => {
  let release!: (result: SessionHistory) => void;
  vi.mocked(loadSessionHistory).mockReturnValue(new Promise((resolve) => (release = resolve)));
  await render();
  await shortcut({ shiftKey: false });
  await render({ ...ready, sessionId: "other", sessionFile: "C:\\other.jsonl" });
  await act(async () => release(history));
  expect(navigateSessionHistory).not.toHaveBeenCalled();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it("does not open a duplicate tree for repeat, IME, or another modal", async () => {
  await render();
  await shortcut({ repeat: true });
  await shortcut({ isComposing: true });
  const modal = document.createElement("div");
  modal.setAttribute("role", "dialog");
  document.body.append(modal);
  await shortcut();
  modal.remove();
  expect(loadSessionHistory).not.toHaveBeenCalled();
  await shortcut();
  await shortcut({ repeat: true });
  expect(loadSessionHistory).toHaveBeenCalledOnce();
});

it("consumes /tree without sending it or stopping active work", async () => {
  await render({ ...ready, activity: "streaming", idle: false, canSend: true });
  await edit("/tree");
  await act(async () =>
    editor().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
  );
  expect(loadSessionHistory).toHaveBeenCalledWith("session");
  expect(editor().value).toBe("");
  expect(sendConversation).not.toHaveBeenCalled();
  expect(stopConversationForHistory).not.toHaveBeenCalled();
});

it("waits for the Stop receipt to be applied and saved before changing history", async () => {
  const streaming: Session = { ...ready, activity: "streaming", idle: false, canSend: true };
  vi.mocked(stopConversationForHistory).mockResolvedValue({
    ok: true,
    stopped: true,
    recallId: "receipt",
  });
  let release!: () => void;
  vi.mocked(acknowledgeQueueRecall).mockReturnValue(new Promise((resolve) => (release = resolve)));
  await render(streaming);
  await shortcut();
  const item = document.querySelector<HTMLElement>("#history-question");
  if (!item) throw new Error("Missing history entry");
  await act(async () =>
    item.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
  );
  await button("Replace text");
  expect(navigateSessionHistory).not.toHaveBeenCalled();
  await render({
    ...streaming,
    activity: "idle",
    idle: true,
    recalls: [{ id: "receipt", steering: ["queued"], followUp: [], uncertain: false }],
  });
  expect(editor().value).toBe("queued\n\nunsent draft");
  expect(navigateSessionHistory).not.toHaveBeenCalled();
  await act(async () => release());
  expect(navigateSessionHistory).toHaveBeenCalledWith({
    sessionId: "session",
    targetId: "question",
    expectedLeafId: "answer",
  });
  expect(editor().value).toBe("queued\n\nunsent draft");
});

it("preserves recalled text when its event arrives before the Stop response", async () => {
  const streaming: Session = { ...ready, activity: "streaming", idle: false, canSend: true };
  let finishStop!: (result: Awaited<ReturnType<typeof stopConversationForHistory>>) => void;
  vi.mocked(stopConversationForHistory).mockReturnValue(
    new Promise((resolve) => (finishStop = resolve)),
  );
  await render(streaming);
  await shortcut();
  const item = document.querySelector<HTMLElement>("#history-question")!;
  await act(async () =>
    item.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
  );
  await button("Replace text");
  await render({
    ...streaming,
    recalls: [{ id: "receipt", steering: ["queued"], followUp: [], uncertain: false }],
  });
  expect(acknowledgeQueueRecall).toHaveBeenCalledWith("session", "receipt");
  expect(navigateSessionHistory).not.toHaveBeenCalled();
  await act(async () => finishStop({ ok: true, stopped: true, recallId: "receipt" }));
  expect(navigateSessionHistory).toHaveBeenCalledOnce();
  expect(editor().value).toBe("queued\n\nunsent draft");
});

it("leaves an uncertain Stop recall available for review without navigating", async () => {
  const streaming: Session = { ...ready, activity: "streaming", idle: false, canSend: true };
  let failStop!: (failure: Error) => void;
  vi.mocked(stopConversationForHistory).mockReturnValue(
    new Promise((_, reject) => (failStop = reject)),
  );
  await render(streaming);
  await shortcut();
  const item = document.querySelector<HTMLElement>("#history-question")!;
  await act(async () =>
    item.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
  );
  await button("Replace text");
  await render({
    ...streaming,
    activity: "idle",
    idle: true,
    recalls: [{ id: "receipt", steering: ["queued"], followUp: [], uncertain: true }],
  });
  await act(async () => failStop(new Error("Queue clearing was uncertain")));
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("uncertain");
  expect(navigateSessionHistory).not.toHaveBeenCalled();
  expect(acknowledgeQueueRecall).not.toHaveBeenCalled();
  await button("Close");
  expect(container?.textContent).toContain("may still be queued or delivered");
  expect(editor().value).toBe("unsent draft");
});
