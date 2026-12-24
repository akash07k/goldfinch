// @vitest-environment happy-dom
import { act } from "react";
import { createDraftRoot as createRoot, type DraftTestRoot } from "../test-support/draft-root";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { unavailable } from "../test-support/unavailable";
import type { ComposerBusySend, ComposerSendKey, ConversationState } from "contracts";
import { sendConversation, stopConversation } from "./conversation";
import { ConversationDraft } from "../composer/conversation-draft";
import { announceForeground } from "../feedback/foreground-announcement";
import { toastForeground } from "../feedback/foreground-toast";
import { createSessionReferences } from "../sessions/session-references";
import { SessionReferencesProvider } from "../sessions/session-references-provider";
import { setRemoteController, setRemoteMode } from "../platform/http";

vi.mock("./conversation", () => ({
  acknowledgeQueueRecall: vi.fn(),
  recallConversationQueues: vi.fn(),
  sendConversation: vi.fn(),
  stopConversation: vi.fn(),
}));
vi.mock("../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
vi.mock("../feedback/foreground-toast", () => ({ toastForeground: vi.fn(() => true) }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const selection = {
  cwd: "C:\\project",
  sessionFile: "C:\\session.jsonl",
  persistence: "persisted" as const,
  draft: "message",
};
const ready: NonNullable<ConversationState["session"]> = {
  sessionId: "session",
  cwd: selection.cwd,
  sessionFile: selection.sessionFile,
  status: "ready",
  idle: false,
  canSend: true,
  inputs: [],
  diagnostics: [],
  entries: [],
};
let root: DraftTestRoot | undefined;
let container: HTMLDivElement | undefined;
let references = createSessionReferences();

function composer(
  session: ConversationState["session"],
  sendKey: ComposerSendKey,
  busySend: ComposerBusySend,
  active: boolean,
) {
  return (
    <ConversationDraft
      selection={selection}
      active={active}
      editable
      session={session}
      connected
      sendKey={sendKey}
      busySend={busySend}
      switching={false}
      registerSwitchDraft={() => () => {}}
      isSwitchPaused={() => false}
    />
  );
}

async function render(
  session = ready,
  sendKey: ComposerSendKey = "enter",
  busySend: ComposerBusySend = "steer",
  active = true,
) {
  if (!container) {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container, [selection]);
    references.setConversation({
      type: "conversation-state",
      session: { ...ready, name: "Original session" },
    });
  }
  await act(async () =>
    root?.render(
      <SessionReferencesProvider references={references}>
        {composer(session, sendKey, busySend, active)}
      </SessionReferencesProvider>,
    ),
  );
}

function button(name: string) {
  const found = [...(container?.querySelectorAll("button") ?? [])].find(
    (element) => element.textContent === name,
  );
  if (!found) throw new Error(`Missing button: ${name}`);
  return found;
}

function editor() {
  const found = container?.querySelector("textarea");
  if (!found) throw new Error("Missing editor");
  return found;
}

async function press(target: HTMLElement, options: KeyboardEventInit) {
  const event = new KeyboardEvent("keydown", {
    bubbles: true,
    cancelable: true,
    ...options,
  });
  await act(async () => target.dispatchEvent(event));
  return event;
}

afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
  references = createSessionReferences();
  setRemoteMode(false);
  vi.resetAllMocks();
});

it.each(["enter", "ctrl-enter"] as const)(
  "sends steering during streaming in %s mode",
  async (sendKey) => {
    vi.mocked(sendConversation).mockResolvedValue();
    await render(ready, sendKey);
    await press(editor(), { key: "Enter", ctrlKey: sendKey === "ctrl-enter" });
    expect(sendConversation).toHaveBeenCalledWith({ sessionId: "session", text: "message" });
    expect(editor().value).toBe("");
  },
);

it("replaces Send with Stop while work is active", async () => {
  await render();
  expect(unavailable(button("Stop"))).toBe(false);
  expect(
    [...container!.querySelectorAll("button")].some((item) => item.textContent === "Send"),
  ).toBe(false);
});

it("keeps submission blocked until a Stop request finishes", async () => {
  let finish!: () => void;
  vi.mocked(stopConversation).mockReturnValue(new Promise((resolve) => (finish = resolve)));
  await render();
  await act(async () => button("Stop").click());
  await render({ ...ready, idle: true });
  expect(unavailable(button("Stopping..."))).toBe(true);
  expect(
    [...container!.querySelectorAll("button")].some((item) => item.textContent === "Send"),
  ).toBe(false);
  await press(editor(), { key: "Enter" });
  expect(sendConversation).not.toHaveBeenCalled();
  expect(announceForeground).toHaveBeenCalledWith("Wait for stopping to finish.");
  await act(async () => finish());
  expect(unavailable(button("Send"))).toBe(false);
});

it.each(["enter", "ctrl-enter"] as const)(
  "uses the follow-up default for the configured %s shortcut while busy",
  async (sendKey) => {
    vi.mocked(sendConversation).mockResolvedValue();
    await render(ready, sendKey, "followUp");
    await press(editor(), { key: "Enter", ctrlKey: sendKey === "ctrl-enter" });
    expect(sendConversation).toHaveBeenCalledWith({
      sessionId: "session",
      text: "message",
      mode: "followUp",
    });
  },
);

it.each([
  ["steer", "Follow-up", "followUp"],
  ["followUp", "Steer", undefined],
] as const)("keeps the explicit %s alternative available", async (busySend, action, mode) => {
  vi.mocked(sendConversation).mockResolvedValue();
  await render(ready, "enter", busySend);
  await act(async () => button(action).click());
  expect(sendConversation).toHaveBeenCalledWith({
    sessionId: "session",
    text: "message",
    ...(mode ? { mode } : {}),
  });
});

it.each(["steer", "followUp"] as const)(
  "names Enter on the busy-default %s button",
  async (busySend) => {
    await render(ready, "enter", busySend);
    expect(button("Steer").getAttribute("aria-keyshortcuts")).toBe(
      busySend === "steer" ? "Enter" : null,
    );
    expect(button("Follow-up").getAttribute("aria-keyshortcuts")).toBe(
      busySend === "steer" ? "Control+Q" : "Control+Q Enter",
    );
  },
);

it("sends normally when idle even when the busy default is follow-up", async () => {
  vi.mocked(sendConversation).mockResolvedValue();
  await render({ ...ready, idle: true }, "enter", "followUp");
  await act(async () => button("Send").click());
  expect(sendConversation).toHaveBeenCalledWith({ sessionId: "session", text: "message" });
});

it.each(["enter", "ctrl-enter"] as const)(
  "announces an empty send with the %s shortcut and the Send button",
  async (sendKey) => {
    await render({ ...ready, idle: true }, sendKey);
    await act(async () => {
      Reflect.set(HTMLTextAreaElement.prototype, "value", "  ", editor());
      editor().dispatchEvent(new Event("input", { bubbles: true }));
    });
    await press(editor(), { key: "Enter", ctrlKey: sendKey === "ctrl-enter" });
    await act(async () => button("Send").click());
    expect(announceForeground).toHaveBeenCalledTimes(2);
    expect(announceForeground).toHaveBeenLastCalledWith("Nothing to send.");
    expect(sendConversation).not.toHaveBeenCalled();
  },
);

it("announces an empty send from the Follow-up button", async () => {
  await render({ ...ready, idle: false });
  await act(async () => {
    Reflect.set(HTMLTextAreaElement.prototype, "value", "", editor());
    editor().dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(unavailable(button("Follow-up"))).toBe(false);
  await act(async () => button("Follow-up").click());
  expect(announceForeground).toHaveBeenLastCalledWith("Nothing to send.");
  expect(sendConversation).not.toHaveBeenCalled();
});

it.each([true, false])("sends follow-up with the button (idle: %s)", async (idle) => {
  vi.mocked(sendConversation).mockResolvedValue();
  await render({ ...ready, idle });
  await act(async () => button("Follow-up").click());
  expect(sendConversation).toHaveBeenCalledWith({
    sessionId: "session",
    text: "message",
    mode: "followUp",
  });
  expect(editor().value).toBe("");
});

it("keeps the draft when the runtime cannot admit a prompt", async () => {
  await render({ ...ready, canSend: false });
  expect(unavailable(button("Steer"))).toBe(true);
  expect(unavailable(button("Follow-up"))).toBe(true);
  expect((await press(editor(), { key: "q", ctrlKey: true })).defaultPrevented).toBe(true);
  expect(sendConversation).not.toHaveBeenCalled();
  expect(editor().value).toBe("message");
  expect(announceForeground).toHaveBeenCalledWith("The conversation is busy. Your draft is kept.");
});

it.each([true, false])("toasts an uncertain send failure, active at failure=%s", async (active) => {
  let reject!: (error: Error) => void;
  vi.mocked(sendConversation).mockReturnValue(new Promise((_, fail) => (reject = fail)));
  await render();
  await press(editor(), { key: "Enter" });
  if (!active) await render(ready, "enter", "steer", false);
  await act(async () => reject(new Error("Connection lost")));
  const detail =
    "Connection lost Send admission is uncertain; check the conversation before retrying.";
  expect(toastForeground).toHaveBeenCalledExactlyOnceWith(
    `${active ? "Cannot send" : "Cannot send in session Original session"}: ${detail}`,
    "error",
  );
  if (active) {
    expect(editor().value).toBe("message");
    expect(container?.textContent).toContain(detail);
    expect(container?.querySelector('[role="alert"]')).toBeNull();
  }
});

it.each([true, false])(
  "presents a deferred send error with session identity, active at failure=%s",
  async (active) => {
    let reject!: (error: Error) => void;
    vi.mocked(sendConversation).mockReturnValue(new Promise((_, fail) => (reject = fail)));
    vi.mocked(toastForeground).mockReturnValueOnce(false).mockReturnValueOnce(true);
    await render();
    await press(editor(), { key: "Enter" });
    if (!active) await render(ready, "enter", "steer", false);
    await act(async () => reject(new Error("Connection lost")));
    if (active) await render(ready, "enter", "steer", false);
    references.setConversation({
      type: "conversation-state",
      session: { ...ready, name: "Renamed session" },
    });
    const message =
      "Cannot send in session Renamed session: Connection lost Send admission is uncertain; check the conversation before retrying.";
    expect(toastForeground).toHaveBeenCalledTimes(1);
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(toastForeground).toHaveBeenCalledTimes(2);
    expect(toastForeground).toHaveBeenLastCalledWith(message, "error");
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    expect(toastForeground).toHaveBeenCalledTimes(2);
  },
);

it("keeps a deferred send failure bound to its original backend", async () => {
  setRemoteMode(true);
  setRemoteController("first");
  let reject!: (error: Error) => void;
  vi.mocked(sendConversation).mockReturnValue(new Promise((_, fail) => (reject = fail)));
  vi.mocked(toastForeground).mockReturnValueOnce(false).mockReturnValueOnce(true);
  await render();
  await press(editor(), { key: "Enter" });
  await act(async () => reject(new Error("Connection lost")));
  setRemoteController("second");
  references.setConversation({
    type: "conversation-state",
    session: { ...ready, name: "Replacement session" },
  });
  await act(async () => window.dispatchEvent(new Event("focus")));
  expect(toastForeground).toHaveBeenLastCalledWith(
    "Cannot send in session Unavailable session: Connection lost Send admission is uncertain; check the conversation before retrying.",
    "error",
  );
});

it("toasts each local draft save failure once across visibility changes", async () => {
  await render();
  const save = vi.spyOn(root!.storage, "setItem").mockImplementation(() => {
    throw new Error("Disk unavailable");
  });
  await act(async () => {
    Reflect.set(HTMLTextAreaElement.prototype, "value", "unsaved draft", editor());
    editor().dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(toastForeground).toHaveBeenCalledExactlyOnceWith(
    "Draft not saved: Disk unavailable",
    "error",
  );
  await render(ready, "enter", "steer", false);
  await render();
  expect(toastForeground).toHaveBeenCalledOnce();
  expect(editor().value).toBe("unsaved draft");
  expect(container?.textContent).toContain("Draft not saved or loaded: Disk unavailable");
  expect(container?.querySelector('[role="alert"]')).toBeNull();
  save.mockImplementation(() => {
    throw new Error("Still unavailable");
  });
  await act(async () => button("Retry local draft storage").click());
  expect(toastForeground).toHaveBeenLastCalledWith("Draft not saved: Still unavailable", "error");
  expect(announceForeground).not.toHaveBeenCalledWith("Draft saved.");
  save.mockRestore();
  button("Retry local draft storage").focus();
  await act(async () => button("Retry local draft storage").click());
  expect(announceForeground).toHaveBeenCalledWith("Draft saved.");
  expect(document.activeElement).toBe(editor());
});

it("announces a saved draft loaded after a failed read", async () => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container, [selection]);
  const read = vi.spyOn(root.storage, "getItem").mockImplementation(() => {
    throw new Error("Storage blocked");
  });
  await render();
  expect(container.textContent).toContain("Draft not saved or loaded: Storage blocked");
  read.mockRestore();
  await act(async () => button("Retry local draft storage").click());
  expect(announceForeground).toHaveBeenCalledWith("Saved draft loaded.");
  expect(editor().value).toBe(selection.draft);
});

it("moves focus to the message box when the focused Steer button goes away", async () => {
  await render();
  button("Steer").focus();
  await render({ ...ready, idle: true });
  expect(document.activeElement).toBe(editor());
});

it("scopes Ctrl+Q away from unrelated editors, dialogs, and IME composition", async () => {
  vi.mocked(sendConversation).mockResolvedValue();
  await render(ready, "enter", "followUp");
  expect(
    (await press(editor(), { key: "q", ctrlKey: true, isComposing: true })).defaultPrevented,
  ).toBe(false);
  const other = document.createElement("input");
  document.body.append(other);
  expect((await press(other, { key: "q", ctrlKey: true })).defaultPrevented).toBe(false);
  const dialog = document.createElement("div");
  dialog.setAttribute("role", "dialog");
  document.body.append(dialog);
  expect((await press(editor(), { key: "q", ctrlKey: true })).defaultPrevented).toBe(false);
  dialog.remove();
  other.remove();
  expect((await press(editor(), { key: "q", ctrlKey: true })).defaultPrevented).toBe(true);
  expect(sendConversation).toHaveBeenCalledExactlyOnceWith({
    sessionId: "session",
    text: "message",
    mode: "followUp",
  });
});
