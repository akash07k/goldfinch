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

async function render(session = ready) {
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

it("shows a history shortcut failure in a Toast", async () => {
  vi.mocked(loadSessionHistory).mockRejectedValue(new Error("History unavailable"));
  await render();
  editor().focus();
  await shortcut({ altKey: false, shiftKey: false, ctrlKey: true });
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
  await shortcut({ altKey: false, shiftKey: false, ctrlKey: true });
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
  await shortcut({ altKey: false, shiftKey: false, ctrlKey: true });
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
  await shortcut({ altKey: false, shiftKey: false, ctrlKey: true });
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

