// @vitest-environment happy-dom
import { act } from "react";
import { createDraftRoot as createRoot, type DraftTestRoot } from "../test-support/draft-root";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { unavailable } from "../test-support/unavailable";
import type { NavigationPreferences, SessionDiscovery } from "contracts";
import {
  loadConversationSelection,
  loadSessionVisits,
  openConversation,
  stopConversation,
} from "../conversation/conversation";
import { ConversationView } from "../conversation/conversation-view";
import { announceForeground } from "../feedback/foreground-announcement";
import { toastForeground } from "../feedback/foreground-toast";
import { chooseWorkingDirectory } from "../platform/platform";
import { setRemoteController, setRemoteMode } from "../platform/http";
import type { TranscriptMessage } from "../transcript/data/transcript-messages";
import { sessionShortcutFor, useGlobalShortcuts } from "./session-shortcuts";

vi.mock("../conversation/conversation", () => ({
  loadConversationSelection: vi.fn(),
  loadSessionVisits: vi.fn(),
  openConversation: vi.fn(),
  sendConversation: vi.fn(),
  stopConversation: vi.fn(),
}));
vi.mock("../platform/platform", () => ({ chooseWorkingDirectory: vi.fn() }));
vi.mock("../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
vi.mock("../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const cwd = "C:\\project";
const sessions = Array.from({ length: 10 }, (_, index) => ({
  id: `${index + 1}`,
  path: `C:\\sessions\\${index + 1}.jsonl`,
  cwd,
  name: `Session ${index + 1}`,
  firstMessage: "",
  modified: "2026-01-01T00:00:00.000Z",
  messageCount: 1,
}));
const pins = sessions.map((session) => ({ cwd, sessionFile: session.path }));
const navigation: NavigationPreferences = { pinnedDirectories: [], pinnedSessions: pins };
const discovery: SessionDiscovery = {
  type: "session-discovery",
  directories: [
    { cwd, sessions, today: [], yesterday: [], last7Days: [], last15Days: [], last30Days: [] },
  ],
  errors: [],
};
const selection = {
  cwd,
  sessionFile: sessions[0]!.path,
  persistence: "persisted" as const,
  draft: "draft",
};
const session = {
  sessionId: "1",
  sessionFile: selection.sessionFile,
  cwd,
  status: "ready" as const,
  idle: true,
  inputs: [],
  diagnostics: [],
  entries: [],
};

let root: DraftTestRoot | undefined;
let container: HTMLDivElement | undefined;
afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
  vi.resetAllMocks();
});

async function setup(options?: {
  busy?: boolean;
  visitFailure?: boolean;
  messages?: TranscriptMessage[];
}) {
  vi.mocked(loadConversationSelection).mockResolvedValue(selection);
  if (options?.visitFailure) {
    vi.mocked(loadSessionVisits).mockRejectedValueOnce(new Error("Cannot read visit history"));
  }
  vi.mocked(loadSessionVisits).mockResolvedValue([pins[0]!, pins[2]!, pins[1]!]);
  vi.mocked(openConversation).mockResolvedValue({ sessionId: "other" });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container, [selection]);
  const onNavigation = vi.fn().mockResolvedValue(navigation);
  await act(async () =>
    root?.render(
      <ConversationView
        session={{ ...session, idle: !options?.busy }}
        connected
        navigation={navigation}
        discovery={discovery}
        onNavigation={onNavigation}
        messages={options?.messages}
      />,
    ),
  );
  return {
    editor: container.querySelector("textarea")!,
    onNavigation,
  };
}

async function press(target: HTMLElement, options: KeyboardEventInit) {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...options });
  await act(async () => target.dispatchEvent(event));
  return event;
}

it("expands sessions for search and retains the search when collapsed", async () => {
  const { editor } = await setup();
  const disclosure = container!.querySelector<HTMLButtonElement>("#sessions-disclosure")!;
  const tree = container!.querySelector<HTMLElement>('[role="tree"][aria-label="Sessions"]')!;
  expect(disclosure.getAttribute("aria-expanded")).toBe("false");
  expect(tree.closest("[hidden]")).not.toBeNull();

  editor.focus();
  await press(editor, { key: "k", ctrlKey: true });
  const search = document.activeElement as HTMLInputElement;
  expect(search.tagName).toBe("INPUT");
  expect(disclosure.getAttribute("aria-expanded")).toBe("true");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
      search,
      "Session 2",
    );
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => disclosure.click());
  expect(tree.closest("[hidden]")).not.toBeNull();
  await act(async () => disclosure.click());
  expect(search.value).toBe("Session 2");
});

it("returns from the expanded tree to the previously focused conversation control", async () => {
  const { editor } = await setup();
  const conversation = editor.closest("section")!;
  const button = document.createElement("button");
  conversation.append(button);
  try {
    button.focus();
    await press(button, { key: "'", code: "Quote", altKey: true });
    const tree = container!.querySelector<HTMLElement>('[role="tree"][aria-label="Sessions"]')!;
    expect(tree.contains(document.activeElement)).toBe(true);
    await press(document.activeElement as HTMLElement, { key: "'", code: "Quote", altKey: true });
    expect(document.activeElement).toBe(button);
  } finally {
    button.remove();
  }
});

it("opens a second tab explicitly and activates tabs manually", async () => {
  const { onNavigation } = await setup();
  await act(async () =>
    container!.querySelector<HTMLButtonElement>("#sessions-disclosure")!.click(),
  );
  const item = document.getElementById(`session-${encodeURIComponent(sessions[1]!.path)}`)!;
  await act(async () =>
    item.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  const action = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
    (candidate) => candidate.textContent?.startsWith("Open in new tab"),
  );
  expect(action).toBeDefined();
  vi.mocked(loadConversationSelection).mockResolvedValue({
    ...selection,
    sessionFile: sessions[1]!.path,
  });
  await act(async () => action!.click());
  await act(async () =>
    root?.render(
      <ConversationView
        session={{ ...session, sessionId: "2", sessionFile: sessions[1]!.path }}
        connected
        navigation={navigation}
        discovery={discovery}
        onNavigation={onNavigation}
      />,
    ),
  );
  const tabs = [...container!.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
  expect(tabs.map((tab) => tab.textContent)).toEqual(["Session 1", "Session 2"]);
  expect(tabs[1]!.getAttribute("aria-selected")).toBe("true");
  for (const tab of tabs) {
    const panel = document.getElementById(tab.getAttribute("aria-controls")!);
    expect(panel?.getAttribute("aria-labelledby")).toBe(tab.id);
  }
  vi.mocked(openConversation).mockClear();
  await act(async () => tabs[1]!.focus());
  await press(tabs[1]!, { key: "ArrowLeft" });
  expect(document.activeElement).toBe(tabs[0]);
  expect(tabs[1]!.getAttribute("aria-selected")).toBe("true");
  expect(openConversation).not.toHaveBeenCalled();
  vi.mocked(loadConversationSelection).mockResolvedValue(selection);
  await press(tabs[0]!, { key: "1", code: "Digit1", ctrlKey: true });
  expect(openConversation).toHaveBeenCalledWith(pins[0]);
  await act(async () =>
    root?.render(
      <ConversationView
        session={session}
        connected
        navigation={navigation}
        discovery={discovery}
        onNavigation={onNavigation}
      />,
    ),
  );
  const second = [...container!.querySelectorAll<HTMLButtonElement>('[role="tab"]')][1]!;
  await act(async () => second.focus());
  await press(second, { key: "Delete" });
  expect(container!.querySelectorAll('[role="tab"]')).toHaveLength(1);
  expect(container!.querySelector('[role="tab"]')?.getAttribute("aria-selected")).toBe("true");
});

it("keeps the active tab and draft if closing cannot save the draft", async () => {
  const { editor } = await setup();
  vi.spyOn(root!.storage, "setItem").mockImplementation(() => {
    throw new Error("Disk unavailable");
  });
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
      editor,
      "unsaved edit",
    );
    editor.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const close = container!.querySelector<HTMLButtonElement>(
    '[aria-label^="Close "][aria-label$=" tab"]',
  )!;
  await act(async () => close.click());
  expect(container!.querySelectorAll('[role="tab"]')).toHaveLength(1);
  expect(editor.value).toBe("unsaved edit");
  expect(toastForeground).toHaveBeenCalledWith(
    expect.stringContaining("Cannot close the tab:"),
    "error",
  );
});

it("keeps the conversation empty after closing the last tab and reconnecting", async () => {
  setRemoteMode(true);
  setRemoteController("controller");
  try {
    const { onNavigation } = await setup();
    await vi.waitFor(() =>
      expect(container!.querySelector('[aria-label^="Close "][aria-label$=" tab"]')).not.toBeNull(),
    );
    const close = container!.querySelector<HTMLButtonElement>(
      '[aria-label^="Close "][aria-label$=" tab"]',
    )!;
    await act(async () => close.click());
    expect(container!.querySelector('[role="tab"]')).toBeNull();
    expect(container!.querySelector("textarea")).toBeNull();
    expect(root!.store.load(selection.sessionFile)?.draft).toBe("draft");
    expect(stopConversation).not.toHaveBeenCalled();
    const render = (connected: boolean) =>
      root?.render(
        <ConversationView
          session={session}
          connected={connected}
          navigation={navigation}
          discovery={discovery}
          onNavigation={onNavigation}
        />,
      );
    await act(async () => render(false));
    await act(async () => render(true));
    expect(container!.querySelector('[role="tab"]')).toBeNull();
    expect(container!.querySelector("textarea")).toBeNull();
    await act(async () =>
      container!.querySelector<HTMLButtonElement>("#sessions-disclosure")!.click(),
    );
    const item = document.getElementById(`session-${encodeURIComponent(selection.sessionFile)}`)!;
    await act(async () => item.focus());
    await press(item, { key: "Enter" });
    expect(openConversation).toHaveBeenCalledWith({ cwd, sessionFile: selection.sessionFile });
    expect(container!.querySelectorAll('[role="tab"]')).toHaveLength(1);
  } finally {
    setRemoteController(undefined);
    setRemoteMode(false);
  }
});

it("says why a message or session shortcut cannot run", async () => {
  function Notice({ open }: { open: boolean }) {
    useGlobalShortcuts(open);
    return null;
  }
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container, [selection]);
  const message = { key: "1", code: "Digit1", altKey: true };
  const cancel = { key: "c", altKey: true };
  const expectSpoken = async (target: HTMLElement, options: KeyboardEventInit, spoken?: string) => {
    vi.mocked(announceForeground).mockClear();
    await press(target, options);
    if (spoken) expect(announceForeground).toHaveBeenCalledExactlyOnceWith(spoken);
    else expect(announceForeground).not.toHaveBeenCalled();
  };
  await act(async () => root?.render(<Notice open={false} />));
  await expectSpoken(document.body, message, "No conversation open.");
  await expectSpoken(document.body, cancel, "No conversation open.");
  await expectSpoken(document.body, { key: "1", code: "Digit1", ctrlKey: true, shiftKey: true });
  await act(async () => root?.render(<Notice open />));
  await expectSpoken(document.body, message);

  const overlay = document.createElement("div");
  overlay.innerHTML = `<div role="dialog" aria-labelledby="title"><h2 id="title">Settings</h2>
    <input type="checkbox"><input type="text"></div>`;
  document.body.append(overlay);
  try {
    const [checkbox, field] = overlay.querySelectorAll("input");
    const blocked = "Settings is open. Close it to use this shortcut.";
    await expectSpoken(checkbox!, message, blocked);
    await expectSpoken(
      checkbox!,
      { key: "1", code: "Digit1", ctrlKey: true, shiftKey: true },
      blocked,
    );
    await expectSpoken(checkbox!, cancel, blocked);
    await expectSpoken(field!, message);
    overlay.firstElementChild!.insertAdjacentHTML(
      "beforeend",
      `<button type="button" aria-keyshortcuts="Alt+C">Cancel</button>`,
    );
    await expectSpoken(checkbox!, cancel);
    overlay.innerHTML += `<div role="menu"></div>`;
    await expectSpoken(
      document.body,
      message,
      "A menu is open. Press Escape to use this shortcut.",
    );
  } finally {
    overlay.remove();
  }
});

it("announces the current pin without moving focus and opens slot zero after saving the draft", async () => {
  const { editor } = await setup();
  editor.focus();
  expect(
    (await press(editor, { key: "1", code: "Digit1", ctrlKey: true, shiftKey: true }))
      .defaultPrevented,
  ).toBe(true);
  expect(announceForeground).toHaveBeenLastCalledWith("This session is already open.");
  expect(document.activeElement).toBe(editor);
  expect(openConversation).not.toHaveBeenCalled();

  const descriptor = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value");
  await act(async () => {
    descriptor?.set?.call(editor, "latest draft");
    editor.dispatchEvent(new Event("input", { bubbles: true }));
  });
  vi.mocked(loadConversationSelection).mockResolvedValue({
    ...selection,
    sessionFile: pins[9]!.sessionFile,
    draft: "",
  });
  expect(
    (await press(editor, { key: "0", code: "Digit0", ctrlKey: true, shiftKey: true }))
      .defaultPrevented,
  ).toBe(true);
  expect(root!.store.load(selection.sessionFile)?.draft).toBe("latest draft");
  expect(openConversation).toHaveBeenCalledWith(pins[9]);
  expect(announceForeground).toHaveBeenLastCalledWith("Session 10 opened.");
});

it("uses physical shifted digits for recent visits and excludes the current session", async () => {
  const { editor } = await setup();
  vi.mocked(loadConversationSelection).mockResolvedValue({
    ...selection,
    sessionFile: pins[1]!.sessionFile,
  });
  expect(
    (await press(editor, { key: "@", code: "Digit2", altKey: true, shiftKey: true }))
      .defaultPrevented,
  ).toBe(true);
  expect(openConversation).toHaveBeenCalledWith(pins[1]);
  expect(announceForeground).toHaveBeenLastCalledWith("Session 2 opened.");
});

it("waits for the saved selection before announcing a shortcut switch", async () => {
  const { editor } = await setup();
  let finishSelection!: (value: typeof selection) => void;
  vi.mocked(loadConversationSelection).mockReturnValueOnce(
    new Promise((resolve) => {
      finishSelection = resolve;
    }),
  );
  await press(editor, { key: "2", code: "Digit2", ctrlKey: true, shiftKey: true });
  expect(announceForeground).not.toHaveBeenCalledWith("Session 2 opened.");
  await act(async () => finishSelection({ ...selection, sessionFile: pins[1]!.sessionFile }));
  expect(announceForeground).toHaveBeenLastCalledWith("Session 2 opened.");
});

it("does not announce success when the saved selection is a different session", async () => {
  const { editor } = await setup();
  await press(editor, { key: "2", code: "Digit2", ctrlKey: true, shiftKey: true });
  expect(openConversation).toHaveBeenCalledWith(pins[1]);
  expect(announceForeground).not.toHaveBeenCalledWith("Session 2 opened.");
});

it("cycles between the session tree and editor without stealing modal input", async () => {
  const { editor } = await setup();
  editor.focus();
  expect((await press(editor, { key: "'", code: "Quote", altKey: true })).defaultPrevented).toBe(
    true,
  );
  const tree = container!.querySelector<HTMLElement>('[role="tree"][aria-label="Sessions"]')!;
  expect(tree.contains(document.activeElement)).toBe(true);
  const item = document.activeElement as HTMLElement;
  expect((await press(item, { key: "'", code: "Quote", altKey: true })).defaultPrevented).toBe(
    true,
  );
  expect(document.activeElement).toBe(editor);
  await press(editor, { key: "'", code: "Quote", altKey: true });
  editor.disabled = true;
  await press(document.activeElement as HTMLElement, { key: "'", code: "Quote", altKey: true });
  expect(announceForeground).toHaveBeenLastCalledWith("Message editor is unavailable.");
  editor.disabled = false;
  editor.readOnly = true;
  await press(document.activeElement as HTMLElement, { key: "'", code: "Quote", altKey: true });
  expect(announceForeground).toHaveBeenLastCalledWith("Message editor is unavailable.");
  editor.readOnly = false;
  tree.hidden = true;
  editor.focus();
  await press(editor, { key: "'", code: "Quote", altKey: true });
  expect(announceForeground).toHaveBeenLastCalledWith("The session tree is unavailable or empty.");
  tree.hidden = false;
  expect(
    (await press(editor, { key: "'", code: "Quote", altKey: true, isComposing: true }))
      .defaultPrevented,
  ).toBe(false);
  expect(
    (await press(editor, { key: "'", code: "Quote", altKey: true, ctrlKey: true }))
      .defaultPrevented,
  ).toBe(false);
  expect(document.activeElement).toBe(editor);
  const dialog = document.createElement("div");
  dialog.setAttribute("role", "dialog");
  const input = document.createElement("input");
  dialog.append(input);
  document.body.append(dialog);
  try {
    input.focus();
    expect((await press(input, { key: "'", code: "Quote", altKey: true })).defaultPrevented).toBe(
      false,
    );
    expect(document.activeElement).toBe(input);
  } finally {
    dialog.remove();
  }
});

it.each(["same", "missing", "changed"] as const)(
  "returns from the tree to the heading only when it is available in the %s session",
  async (scenario) => {
    const messages: TranscriptMessage[] = [
      {
        id: "message",
        role: "user",
        parts: [{ id: "message:0", type: "text", text: "Hello", streaming: false }],
      },
    ];
    const { editor, onNavigation } = await setup({ messages });
    const heading = container!.querySelector<HTMLElement>('[data-message-heading="message"]')!;
    heading.focus();
    await press(heading, { key: "'", code: "Quote", altKey: true });
    const tree = container!.querySelector<HTMLElement>('[role="tree"][aria-label="Sessions"]')!;
    expect(tree.contains(document.activeElement)).toBe(true);
    if (scenario !== "same") {
      await act(async () =>
        root?.render(
          <ConversationView
            session={scenario === "changed" ? { ...session, sessionId: "other" } : session}
            connected
            navigation={navigation}
            discovery={discovery}
            onNavigation={onNavigation}
            messages={scenario === "missing" ? [] : messages}
          />,
        ),
      );
    }
    await press(document.activeElement as HTMLElement, { key: "'", code: "Quote", altKey: true });
    expect(document.activeElement).toBe(scenario === "same" ? heading : editor);
  },
);

it("opens a pinned session during work and reports missing shortcuts", async () => {
  const { editor } = await setup({ busy: true });
  await press(editor, { key: "2", code: "Digit2", ctrlKey: true, shiftKey: true });
  expect(openConversation).toHaveBeenCalledWith(pins[1]);
  await press(editor, { key: "4", code: "Digit4", altKey: true, shiftKey: true });
  expect(announceForeground).toHaveBeenLastCalledWith("No recent session in that slot.");
});

it("reports an unavailable visit history and enables recent shortcuts after retry", async () => {
  const { editor } = await setup({ visitFailure: true });
  expect(container!.textContent).toContain("Cannot read visit history");
  expect(toastForeground).toHaveBeenCalledWith(
    "Cannot load recent sessions: Cannot read visit history",
    "error",
  );
  await press(editor, { key: "!", code: "Digit1", altKey: true, shiftKey: true });
  expect(announceForeground).toHaveBeenLastCalledWith("Recent sessions are unavailable.");
  const retry = [...container!.querySelectorAll("button")].find((button) =>
    button.textContent?.includes("Retry loading recent sessions"),
  )!;
  await act(async () => retry.click());
  expect(container!.textContent).not.toContain("Cannot read visit history");
  vi.mocked(loadConversationSelection).mockResolvedValue({
    ...selection,
    sessionFile: pins[2]!.sessionFile,
  });
  await press(editor, { key: "!", code: "Digit1", altKey: true, shiftKey: true });
  expect(openConversation).toHaveBeenCalledWith(pins[2]);
});

it("reports a failed shortcut switch without losing the selected draft", async () => {
  const { editor } = await setup();
  vi.mocked(openConversation).mockRejectedValueOnce(new Error("Session no longer available"));
  await press(editor, { key: "2", code: "Digit2", ctrlKey: true, shiftKey: true });
  expect(container!.textContent).toContain("Session no longer available");
  expect(toastForeground).toHaveBeenCalledWith("Session no longer available", "error");
  expect(container!.querySelector("textarea")?.value).toBe("draft");
  expect(loadConversationSelection).toHaveBeenCalledTimes(2);
  expect(announceForeground).not.toHaveBeenCalledWith("Session 2 opened.");
});

it("uses Ctrl+N in the desktop app and Alt+N in a browser", () => {
  const kind = (modifiers: KeyboardEventInit) =>
    sessionShortcutFor(new KeyboardEvent("keydown", { key: "n", ...modifiers }))?.kind;
  expect([kind({ altKey: true }), kind({ ctrlKey: true })]).toEqual(["new", undefined]);
  vi.stubGlobal("__TAURI__", { core: { invoke: vi.fn() } });
  try {
    expect([kind({ altKey: true }), kind({ ctrlKey: true })]).toEqual([undefined, "new"]);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("opens the new-session dialog with Alt+N and leaves modal, repeated and composition input alone", async () => {
  const { editor } = await setup();
  const dialog = document.createElement("div");
  dialog.setAttribute("role", "dialog");
  const input = document.createElement("input");
  dialog.append(input);
  document.body.append(dialog);
  try {
    expect((await press(input, { key: "n", altKey: true })).defaultPrevented).toBe(true);
    await press(editor, { key: "2", code: "Digit2", ctrlKey: true, shiftKey: true, repeat: true });
    expect(openConversation).not.toHaveBeenCalled();
  } finally {
    dialog.remove();
  }
  expect(
    (await press(editor, { key: "n", altKey: true, isComposing: true })).defaultPrevented,
  ).toBe(false);
  expect((await press(editor, { key: "n", altKey: true, repeat: true })).defaultPrevented).toBe(
    true,
  );
  expect(openConversation).not.toHaveBeenCalled();
  await press(editor, { key: "n", altKey: true });
  expect(openConversation).not.toHaveBeenCalled();
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain(cwd);
});

it("opens the directory choice with Alt+N when no session is selected", async () => {
  vi.mocked(loadConversationSelection).mockResolvedValue(null);
  vi.mocked(loadSessionVisits).mockResolvedValue([]);
  vi.mocked(chooseWorkingDirectory).mockResolvedValue(null);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root?.render(<ConversationView session={null} connected />));
  const create = container.querySelector<HTMLButtonElement>("#new-session");
  expect(unavailable(create)).toBe(false);
  await press(create!, { key: "n", altKey: true });
  expect(chooseWorkingDirectory).not.toHaveBeenCalled();
  const browse = [...document.querySelectorAll("button")].find(
    (button) => button.textContent === "Browse...",
  );
  if (!browse) throw new Error("Missing Browse button");
  await act(async () => browse.click());
  expect(chooseWorkingDirectory).toHaveBeenCalledOnce();
  expect(announceForeground).not.toHaveBeenCalledWith("Session switching is unavailable.");
});

it("suppresses Ctrl+P without blocking the tree pin action", async () => {
  const { editor, onNavigation } = await setup();
  expect((await press(editor, { key: "p", ctrlKey: true })).defaultPrevented).toBe(true);
  expect(onNavigation).not.toHaveBeenCalled();
  const item = document.getElementById(`session-${encodeURIComponent(sessions[0]!.path)}`)!;
  await press(item, { key: "p", ctrlKey: true, repeat: true });
  await press(item, { key: "p", ctrlKey: true, isComposing: true });
  expect(onNavigation).not.toHaveBeenCalled();
  expect((await press(item, { key: "p", ctrlKey: true })).defaultPrevented).toBe(true);
  expect(onNavigation).toHaveBeenCalledWith({
    kind: "session",
    cwd,
    sessionFile: sessions[0]!.path,
    pinned: false,
  });
});
