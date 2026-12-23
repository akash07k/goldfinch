// @vitest-environment happy-dom
import { act } from "react";
import { createDraftRoot as createRoot, type DraftTestRoot } from "../test-support/draft-root";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { unavailable } from "../test-support/unavailable";
import type { ConversationState } from "contracts";
import {
  acknowledgeQueueRecall,
  recallConversationQueues,
  sendConversation,
  stopConversation,
} from "./conversation";
import { ConversationDraft } from "../composer/conversation-draft";
import { pauseDeletionDraft } from "../sessions/recovery/deletion-draft";
import { announceForeground } from "../feedback/foreground-announcement";
import { toastForeground } from "../feedback/foreground-toast";
import { StopControl } from "./stop-control";
import { setRemoteController, setRemoteMode } from "../platform/http";

vi.mock("./conversation", () => ({
  acknowledgeQueueRecall: vi.fn(),
  claimQueueRecall: vi.fn(async () => "claimed"),
  recallConversationQueues: vi.fn(),
  sendConversation: vi.fn(),
  stopConversation: vi.fn(),
}));
vi.mock("../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
vi.mock("../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const selection = {
  cwd: "C:\\project",
  sessionFile: "C:\\session.jsonl",
  persistence: "persisted" as const,
  draft: "existing draft",
};
const ready: NonNullable<ConversationState["session"]> = {
  sessionId: "session",
  cwd: selection.cwd,
  sessionFile: selection.sessionFile,
  status: "ready",
  idle: false,
  inputs: [],
  diagnostics: [],
  entries: [],
  recalls: [],
};
const receipt = {
  id: "recall",
  steering: ["one", "one"],
  followUp: ["later"],
  uncertain: false,
};
let root: DraftTestRoot | undefined;
let container: HTMLDivElement | undefined;

async function render(
  session: ConversationState["session"],
  active = true,
  showStop = false,
  currentSelection = selection,
  connected = true,
) {
  if (!container) {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container, [currentSelection]);
  }
  await act(async () =>
    root?.render(
      <>
        <ConversationDraft
          selection={currentSelection}
          active={active}
          editable={active}
          session={session}
          connected={connected}
          sendKey="enter"
          switching={false}
          registerSwitchDraft={() => () => {}}
          isSwitchPaused={() => false}
        />
        {showStop && session && <StopControl session={session} connected />}
      </>,
    ),
  );
}

function editor() {
  const element = container?.querySelector("textarea");
  if (!element) throw new Error("Missing draft");
  return element;
}

function button(name: string) {
  const element = [...(container?.querySelectorAll("button") ?? [])].find(
    (candidate) => candidate.textContent === name,
  );
  if (!element) throw new Error(`Missing button: ${name}`);
  return element;
}

afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
  setRemoteMode(false);
  vi.resetAllMocks();
});

it("preserves the local draft and requires send review when reconnecting during a recall", async () => {
  setRemoteMode(true);
  setRemoteController("first");
  let rejectSend!: (error: Error) => void;
  vi.mocked(sendConversation).mockReturnValueOnce(
    new Promise((_, reject) => (rejectSend = reject)),
  );
  vi.mocked(acknowledgeQueueRecall).mockResolvedValue();
  const idle = { ...ready, idle: true };
  await render(idle);
  await act(async () => button("Send").click());
  await render({ ...idle, recalls: [receipt] });
  setRemoteController(undefined);
  await render({ ...idle, recalls: [receipt] }, true, false, selection, false);
  setRemoteController("second");
  await render({ ...idle, recalls: [receipt] }, true, false, { ...selection, draft: "backend" });
  await act(async () => rejectSend(new Error("Connection lost")));
  expect(editor().value).toBe("existing draft");
  expect(container?.textContent).toContain("A previous send could not be confirmed.");
  expect(acknowledgeQueueRecall).not.toHaveBeenCalled();
  await act(async () => button("I reviewed the conversation").click());
  expect(unavailable(button("Add to draft"))).toBe(false);
  await act(async () => button("Add to draft").click());
  expect(editor().value).toContain("one\n\none\n\nlater\n\nexisting draft");
});

it("saves recalled text locally before acknowledging and preserves later edits", async () => {
  let savedAtAcknowledgement: string | null = null;
  vi.mocked(acknowledgeQueueRecall).mockImplementation(async () => {
    savedAtAcknowledgement = root!.storage.getItem(root!.storage.key(0)!);
  });
  await render(ready);
  await render({ ...ready, recalls: [receipt] });
  expect(savedAtAcknowledgement).toContain("one\\n\\none\\n\\nlater");
  expect(editor().value).toBe("one\n\none\n\nlater\n\nexisting draft");
  expect(announceForeground).toHaveBeenCalledWith(
    expect.stringContaining("Queued images, if any, were not restored and need reattaching."),
  );
  const descriptor = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value");
  if (!descriptor?.set) throw new Error("Missing textarea setter");
  await act(async () => {
    descriptor.set?.call(editor(), `${editor().value}\nnew edit`);
    editor().dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(acknowledgeQueueRecall).toHaveBeenCalledWith("session", "recall");
  expect(
    [...Array(root!.storage.length).keys()].map((index) => root!.storage.key(index)),
  ).toHaveLength(1);
  expect(root!.storage.getItem(root!.storage.key(0)!)).toContain("new edit");
});

it("preserves edits made while Stop settles before restoring the ordered recall", async () => {
  let finishStop!: () => void;
  vi.mocked(stopConversation).mockReturnValue(new Promise((resolve) => (finishStop = resolve)));
  vi.mocked(acknowledgeQueueRecall).mockResolvedValue();
  await render(ready, true, true);
  await act(async () => button("Stop").click());
  expect(stopConversation).toHaveBeenCalledWith("session");
  const descriptor = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value");
  if (!descriptor?.set) throw new Error("Missing textarea setter");
  await act(async () => {
    descriptor.set?.call(editor(), "edited while stopping");
    editor().dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(editor().value).toBe("edited while stopping");
  await act(async () => finishStop());
  await render({ ...ready, idle: true, recalls: [receipt] }, true, true);
  expect(editor().value).toBe("one\n\none\n\nlater\n\nedited while stopping");
  expect(acknowledgeQueueRecall).toHaveBeenCalledWith("session", "recall");
});

it("requires review of receipts already present after reload", async () => {
  vi.mocked(acknowledgeQueueRecall).mockResolvedValue();
  await render({ ...ready, recalls: [receipt] });
  expect(editor().value).toBe("existing draft");
  expect(acknowledgeQueueRecall).not.toHaveBeenCalled();
  expect(container?.textContent).toContain("may already be in your draft");
  await act(async () => button("Already in draft").click());
  expect(editor().value).toBe("existing draft");
  expect(acknowledgeQueueRecall).toHaveBeenCalledWith("session", "recall");
  expect(announceForeground).toHaveBeenCalledWith(
    "Queue recall cleared. The draft was not changed.",
  );
  expect(document.activeElement).toBe(editor());
});

it("keeps a failed acknowledgement recoverable without adding the same text twice", async () => {
  vi.mocked(acknowledgeQueueRecall)
    .mockRejectedValueOnce(new Error("Connection lost"))
    .mockResolvedValueOnce();
  await render(ready);
  await render({ ...ready, recalls: [receipt] });
  expect(container?.textContent).toContain("Connection lost");
  expect(container?.querySelector('[role="alert"]')).toBeNull();
  expect(toastForeground).toHaveBeenCalledWith("Cannot confirm recall: Connection lost", "error");
  expect(editor().value).toBe("one\n\none\n\nlater\n\nexisting draft");
  await act(async () => button("Retry recall").click());
  expect(editor().value).toBe("one\n\none\n\nlater\n\nexisting draft");
  expect(acknowledgeQueueRecall).toHaveBeenCalledTimes(2);
});

it("keeps recalled text available when saving the draft fails", async () => {
  vi.mocked(acknowledgeQueueRecall).mockResolvedValue();
  await render(ready);
  const save = vi.spyOn(root!.storage, "setItem").mockImplementation(() => {
    throw new Error("Disk unavailable");
  });
  await render({ ...ready, recalls: [receipt] });
  expect(container?.textContent).toContain("Disk unavailable");
  expect(container?.querySelector('[role="alert"]')).toBeNull();
  expect(toastForeground).toHaveBeenCalledExactlyOnceWith(
    "Draft not saved: Disk unavailable",
    "error",
  );
  expect(acknowledgeQueueRecall).not.toHaveBeenCalled();
  save.mockRestore();
  await act(async () => button("Retry recall").click());
  expect(editor().value).toBe("one\n\none\n\nlater\n\nexisting draft");
  expect(acknowledgeQueueRecall).toHaveBeenCalledWith("session", "recall");
});

it("reports a local save failure for a background recall without acknowledging it", async () => {
  vi.mocked(acknowledgeQueueRecall).mockResolvedValue();
  await render(ready, false);
  vi.spyOn(root!.storage, "setItem").mockImplementation(() => {
    throw new Error("Disk unavailable");
  });
  await render({ ...ready, recalls: [receipt] }, false);
  expect(toastForeground).toHaveBeenCalledWith(
    "Draft not saved in C:\\project: Disk unavailable",
    "error",
  );
  expect(acknowledgeQueueRecall).not.toHaveBeenCalled();
});

it("does not automatically restore a recall with uncertain clearing", async () => {
  await render(ready);
  await render({ ...ready, recalls: [{ ...receipt, uncertain: true }] });
  expect(editor().value).toBe("existing draft");
  expect(container?.textContent).toContain("may still be queued or delivered");
  expect(acknowledgeQueueRecall).not.toHaveBeenCalled();
});

it("restores a newly recalled background session only to its own draft", async () => {
  vi.mocked(acknowledgeQueueRecall).mockResolvedValue();
  await render(ready);
  await render(null, false);
  await render({ ...ready, recalls: [receipt] });
  expect(editor().value).toBe("one\n\none\n\nlater\n\nexisting draft");
  expect(acknowledgeQueueRecall).toHaveBeenCalledWith("session", "recall");
});

it("waits for an in-flight send to settle before inserting recalled text", async () => {
  let accept!: () => void;
  vi.mocked(sendConversation).mockReturnValue(new Promise((resolve) => (accept = resolve)));
  vi.mocked(acknowledgeQueueRecall).mockResolvedValue();
  await render({ ...ready, idle: true });
  await act(async () => button("Send").click());
  await render({ ...ready, recalls: [receipt] });
  expect(editor().value).toBe("existing draft");
  expect(acknowledgeQueueRecall).not.toHaveBeenCalled();
  await act(async () => accept());
  expect(editor().value).toBe("one\n\none\n\nlater");
  expect(acknowledgeQueueRecall).toHaveBeenCalledWith("session", "recall");
});

it("asks for review when an in-flight send has an uncertain outcome", async () => {
  let reject!: (error: Error) => void;
  vi.mocked(sendConversation).mockReturnValue(new Promise((_resolve, fail) => (reject = fail)));
  vi.mocked(acknowledgeQueueRecall).mockResolvedValue();
  await render({ ...ready, idle: true });
  await act(async () => button("Send").click());
  await act(async () => reject(new Error("Connection lost")));
  await render({ ...ready, recalls: [receipt] });
  expect(editor().value).toBe("existing draft");
  expect(container?.textContent).toContain("Review the draft before restoring");
  expect(acknowledgeQueueRecall).not.toHaveBeenCalled();
  await act(async () => button("Add to draft").click());
  expect(editor().value).toBe("one\n\none\n\nlater\n\nexisting draft");
  expect(acknowledgeQueueRecall).toHaveBeenCalledWith("session", "recall");
  await render({ ...ready, idle: true, recalls: [] });
  let control: ReturnType<typeof pauseDeletionDraft> | undefined;
  await act(async () => {
    control = pauseDeletionDraft(selection.sessionFile);
  });
  if (!control) throw new Error("Missing deletion draft");
  const pending = control;
  await expect(pending.settle()).rejects.toThrow(/send needs review/i);
  await act(async () => pending.release());
  expect(button("I reviewed the conversation")).toBeTruthy();
});

it("recalls queued messages without stopping the response", async () => {
  vi.mocked(recallConversationQueues).mockResolvedValue(3);
  vi.mocked(acknowledgeQueueRecall).mockResolvedValue();
  const queued = { ...ready, queues: { steering: ["one", "one"], followUp: ["later"] } };
  await render(queued);
  button("Recall queued messages").focus();
  await act(async () => button("Recall queued messages").click());
  expect(recallConversationQueues).toHaveBeenCalledWith("session");
  expect(stopConversation).not.toHaveBeenCalled();
  await render({ ...queued, queues: { steering: [], followUp: [] }, recalls: [receipt] });
  expect(editor().value).toBe("one\n\none\n\nlater\n\nexisting draft");
  expect(document.activeElement).toBe(editor());
});

it("numbers the recovery buttons of several receipts", async () => {
  await render({ ...ready, recalls: [receipt, { ...receipt, id: "second" }] });
  const names = [...container!.querySelectorAll("button")]
    .map((item) => item.getAttribute("aria-label"))
    .filter((name) => name?.includes("recall"));
  expect(names).toEqual([
    "Add to draft, recall 1",
    "Already in draft, recall 1",
    "Add to draft, recall 2",
    "Already in draft, recall 2",
  ]);
});

it("scopes Alt+Q away from dialogs, other editors, and IME composition", async () => {
  vi.mocked(recallConversationQueues).mockResolvedValue(0);
  await render(ready);
  const press = async (target: HTMLElement, options: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      key: "q",
      altKey: true,
      ...options,
    });
    await act(async () => target.dispatchEvent(event));
    return event;
  };
  expect((await press(editor(), { isComposing: true })).defaultPrevented).toBe(false);
  const other = document.createElement("input");
  document.body.append(other);
  expect((await press(other)).defaultPrevented).toBe(false);
  const dialog = document.createElement("div");
  dialog.setAttribute("role", "dialog");
  document.body.append(dialog);
  expect((await press(editor())).defaultPrevented).toBe(false);
  dialog.remove();
  other.remove();
  expect((await press(editor())).defaultPrevented).toBe(true);
  expect(recallConversationQueues).toHaveBeenCalledTimes(1);
  expect(announceForeground).toHaveBeenCalledWith("No queued messages to recall.");
});

it("recovers recalled text when the recall response is lost", async () => {
  vi.mocked(recallConversationQueues).mockRejectedValue(new Error("Connection lost"));
  vi.mocked(acknowledgeQueueRecall).mockResolvedValue();
  const queued = { ...ready, queues: { steering: ["one"], followUp: [] } };
  await render(queued);
  await act(async () => button("Recall queued messages").click());
  expect(container?.textContent).toContain("Check the queue and draft before retrying");
  expect(container?.querySelector('[role="alert"]')).toBeNull();
  expect(toastForeground).toHaveBeenCalledExactlyOnceWith(
    "Cannot recall: Connection lost Check the queue and draft before retrying.",
    "error",
  );
  await render({ ...queued, queues: { steering: [], followUp: [] }, recalls: [receipt] });
  expect(editor().value).toBe("one\n\none\n\nlater\n\nexisting draft");
  expect(acknowledgeQueueRecall).toHaveBeenCalledWith("session", "recall");
});
