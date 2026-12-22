// @vitest-environment happy-dom
import { act, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { ConversationState, SessionHistory } from "contracts";
import {
  cancelHistorySummary,
  loadSessionHistory,
  navigateSessionHistory,
  stopConversationForHistory,
} from "../../conversation/conversation";
import { announceForeground } from "../../feedback/foreground-announcement";
import { toastForeground } from "../../feedback/foreground-toast";
import { SessionHistoryDialog } from "./session-history-dialog";
import { useSessionHistory } from "./use-session-history";
import { setRemoteController, setRemoteMode } from "../../platform/http";
import { createSessionReferences } from "../session-references";
import { SessionReferencesProvider } from "../session-references-provider";

vi.mock("../../conversation/conversation", () => ({
  cancelHistorySummary: vi.fn(),
  loadSessionHistory: vi.fn(),
  navigateSessionHistory: vi.fn(),
  stopConversationForHistory: vi.fn(),
}));
vi.mock("../../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
vi.mock("../../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

type Session = NonNullable<ConversationState["session"]>;
const session: Session = {
  sessionId: "session",
  cwd: "C:\\project",
  sessionFile: "C:\\session.jsonl",
  status: "ready",
  activity: "idle",
  idle: true,
  inputs: [],
  diagnostics: [],
  entries: [],
};
const history: SessionHistory = {
  sessionId: "session",
  leafId: "answer",
  latestUserMessageId: "question",
  entries: [
    {
      id: "question",
      parentId: null,
      label: "user: Old text",
      restoresText: true,
      searchText: "user Old text",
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
const waitForReceipt = vi.fn(async (_sessionId: string, _id: string) => {});
let root: Root | undefined;
let container: HTMLDivElement | undefined;
let references = createSessionReferences();

function Harness({
  current = session,
  attachments,
}: {
  current?: Session;
  attachments?: string[];
}) {
  const [text, setText] = useState("unsent text");
  const draft = useRef({ text: "unsent text", revision: 0 });
  function update(value: string) {
    draft.current = { text: value, revision: draft.current.revision + 1 };
    setText(value);
  }
  const navigation = useSessionHistory({
    session: current,
    active: true,
    editable: true,
    connected: true,
    switching: false,
    isSwitchPaused: () => false,
    readDraft: () => ({ ...draft.current, attachments }),
    replaceDraft: update,
    waitForReceipt,
  });
  return (
    <>
      <button onClick={() => void navigation.show()}>Open</button>
      <button onClick={() => update("newer draft")}>Edit</button>
      <output>{text}</output>
      <SessionHistoryDialog
        {...navigation}
        onClose={navigation.close}
        onSelect={navigation.select}
        onCancelSummary={() => void navigation.cancelSummary()}
        onConfirm={navigation.answer}
      />
    </>
  );
}

async function render(current = session, attachments?: string[]) {
  references.setConversation({
    type: "conversation-state",
    session: current,
    background:
      current.sessionId === session.sessionId
        ? []
        : [{ ...session, name: "Original session", waiting: false }],
  });
  if (!container) {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  }
  await act(async () =>
    root?.render(
      <SessionReferencesProvider references={references}>
        <Harness current={current} attachments={attachments} />
      </SessionReferencesProvider>,
    ),
  );
}

async function click(label: string) {
  const button = [...document.querySelectorAll("button")].find(
    (item) => item.textContent === label,
  );
  if (!button) throw new Error(`Missing button ${label}`);
  await act(async () => button.click());
}

async function select(id: string) {
  const entry = document.querySelector<HTMLElement>(`#history-${id}`);
  if (!entry) throw new Error(`Missing entry ${id}`);
  await act(async () =>
    entry.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
  );
}

beforeEach(() => {
  vi.mocked(loadSessionHistory).mockResolvedValue(history);
  vi.mocked(navigateSessionHistory).mockResolvedValue({
    sessionId: "session",
    status: "navigated",
    leafId: null,
    editorText: "Old text",
  });
  vi.mocked(stopConversationForHistory).mockResolvedValue({ ok: true, stopped: true });
  waitForReceipt.mockResolvedValue();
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

it("keeps the draft when an old history navigation finishes under a replacement controller", async () => {
  setRemoteMode(true);
  setRemoteController("first");
  let finish!: (result: Awaited<ReturnType<typeof navigateSessionHistory>>) => void;
  vi.mocked(navigateSessionHistory).mockReturnValue(new Promise((resolve) => (finish = resolve)));
  await render();
  await click("Open");
  await select("question");
  await click("Replace text");
  setRemoteController(undefined);
  setRemoteController("second");
  await act(async () =>
    finish({ sessionId: "session", status: "navigated", leafId: null, editorText: "Old text" }),
  );
  expect(container?.querySelector("output")?.textContent).toBe("unsent text");
  expect(loadSessionHistory).toHaveBeenCalledTimes(3);
});

it("confirms before replacing a draft, and cancellation does not navigate or stop", async () => {
  await render({ ...session, activity: "streaming", idle: false });
  await click("Open");
  await act(async () => document.querySelector<HTMLElement>("#history-question")?.focus());
  await select("question");
  expect(announceForeground).toHaveBeenCalledWith("Navigating history.");
  expect(document.body.textContent).toContain("Replace your unsent text");
  expect(document.activeElement?.textContent).toBe("Cancel");
  expect(announceForeground).toHaveBeenCalledWith(
    "Replace your unsent text with historical text? Original entries remain in history. Attachments must be added again.",
  );
  await click("Cancel");
  await vi.waitFor(() => expect(document.activeElement?.id).toBe("history-question"));
  await select("question");
  await act(async () =>
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    ),
  );
  await vi.waitFor(() => expect(document.activeElement?.id).toBe("history-question"));
  expect(stopConversationForHistory).not.toHaveBeenCalled();
  expect(navigateSessionHistory).not.toHaveBeenCalled();
  expect(container?.querySelector("output")?.textContent).toBe("unsent text");
});

it("reports the current leaf without stopping or replacing the draft", async () => {
  await render({ ...session, activity: "streaming", idle: false });
  await click("Open");
  await select("answer");
  expect(announceForeground).toHaveBeenCalledWith("This is the current history position.");
  expect(stopConversationForHistory).not.toHaveBeenCalled();
  expect(navigateSessionHistory).not.toHaveBeenCalled();
});

it("announces attachment names when confirming replacement from the history tree", async () => {
  await render(session, ["sample.png", "notes.txt"]);
  await click("Open");
  await select("question");
  expect(announceForeground).toHaveBeenCalledWith(
    "Replace your unsent draft with historical text? These unsent attachments will be discarded: sample.png, notes.txt.",
  );
});

it("waits for Stop recall acknowledgement and preserves recalled text", async () => {
  let release!: () => void;
  vi.mocked(stopConversationForHistory).mockResolvedValue({
    ok: true,
    stopped: true,
    recallId: "receipt",
  });
  waitForReceipt.mockReturnValue(new Promise((resolve) => (release = resolve)));
  await render({ ...session, activity: "streaming", idle: false });
  await click("Open");
  await select("question");
  await click("Replace text");
  expect(waitForReceipt).toHaveBeenCalledWith("session", "receipt");
  expect(navigateSessionHistory).not.toHaveBeenCalled();
  await click("Edit");
  await act(async () => release());
  expect(navigateSessionHistory).toHaveBeenCalledOnce();
  expect(container?.querySelector("output")?.textContent).toBe("newer draft");
  expect(announceForeground).toHaveBeenCalledWith(
    expect.stringContaining("recalled draft was kept"),
  );
});

it("reconfirms a draft changed while Stop is pending", async () => {
  let finishStop!: (result: Awaited<ReturnType<typeof stopConversationForHistory>>) => void;
  vi.mocked(stopConversationForHistory).mockReturnValue(
    new Promise((resolve) => (finishStop = resolve)),
  );
  await render({ ...session, activity: "streaming", idle: false });
  await click("Open");
  await select("question");
  await click("Replace text");
  await click("Edit");
  await act(async () => finishStop({ ok: true, stopped: true }));
  expect(document.body.textContent).toContain("Replace your unsent text");
  await click("Cancel");
  expect(navigateSessionHistory).not.toHaveBeenCalled();
  expect(announceForeground).toHaveBeenCalledWith(expect.stringContaining("Work was stopped"));
  expect(container?.querySelector("output")?.textContent).toBe("newer draft");
});

it("keeps a newer draft when it changes after navigation starts", async () => {
  let finish!: (result: Awaited<ReturnType<typeof navigateSessionHistory>>) => void;
  vi.mocked(navigateSessionHistory).mockReturnValue(new Promise((resolve) => (finish = resolve)));
  await render();
  await click("Open");
  await select("question");
  await click("Replace text");
  await click("Edit");
  await act(async () =>
    finish({ sessionId: "session", status: "navigated", leafId: null, editorText: "Old text" }),
  );
  expect(container?.querySelector("output")?.textContent).toBe("newer draft");
  expect(announceForeground).toHaveBeenCalledWith(
    expect.stringContaining("newer or recalled draft"),
  );
});

it("does not stop during compaction", async () => {
  await render({ ...session, activity: "compacting", idle: false });
  await click("Open");
  await select("question");
  await click("Replace text");
  expect(stopConversationForHistory).not.toHaveBeenCalled();
  expect(navigateSessionHistory).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain("Wait for the conversation");
});

it("restores confirmed historical text and displays the actual position after extension activity", async () => {
  const actual: SessionHistory = {
    ...history,
    leafId: "extension",
    latestUserMessageId: null,
    entries: [
      ...history.entries,
      {
        id: "extension",
        parentId: null,
        label: "Extension entry: update",
        restoresText: false,
        searchText: "custom update",
        filters: ["all"],
      },
    ],
  };
  vi.mocked(loadSessionHistory)
    .mockResolvedValueOnce(history)
    .mockResolvedValueOnce(history)
    .mockResolvedValueOnce(history)
    .mockResolvedValueOnce(actual);
  vi.mocked(navigateSessionHistory).mockResolvedValue({
    sessionId: "session",
    status: "navigated",
    leafId: "extension",
    editorText: "Old text",
  });
  await render();
  await click("Open");
  await select("question");
  await click("Replace text");
  expect(container?.querySelector("output")?.textContent).toBe("Old text");
  expect(document.body.textContent).toContain(
    "Current position: Extension entry: update (outside filtered results).",
  );
});

it("rejects a stale history selection before asking to stop", async () => {
  vi.mocked(loadSessionHistory)
    .mockResolvedValueOnce(history)
    .mockResolvedValueOnce({ ...history, leafId: "question" });
  await render({ ...session, activity: "streaming", idle: false });
  await click("Open");
  await select("question");
  expect(document.body.textContent).toContain("History changed");
  expect(stopConversationForHistory).not.toHaveBeenCalled();
  expect(navigateSessionHistory).not.toHaveBeenCalled();
});

it("keeps the draft when an extension cancels navigation", async () => {
  vi.mocked(navigateSessionHistory).mockResolvedValue({
    sessionId: "session",
    status: "cancelled",
    leafId: "answer",
  });
  await render();
  await click("Open");
  await select("question");
  await click("Replace text");
  expect(container?.querySelector("output")?.textContent).toBe("unsent text");
  expect(announceForeground).toHaveBeenCalledWith(
    "History navigation was canceled by an extension.",
  );
});

it("does not navigate after Stop or receipt settlement fails", async () => {
  vi.mocked(stopConversationForHistory).mockRejectedValue(new Error("Stop failed"));
  await render({ ...session, activity: "streaming", idle: false });
  await click("Open");
  await select("question");
  await click("Replace text");
  expect(document.body.textContent).toContain("Stop failed");
  expect(document.body.textContent).toContain("Work may have stopped");
  expect(navigateSessionHistory).not.toHaveBeenCalled();
  expect(container?.querySelector("output")?.textContent).toBe("unsent text");
});

it("does not navigate after a recall acknowledgement fails", async () => {
  vi.mocked(stopConversationForHistory).mockResolvedValue({
    ok: true,
    stopped: true,
    recallId: "receipt",
  });
  waitForReceipt.mockRejectedValue(new Error("Cannot confirm recall"));
  await render({ ...session, activity: "streaming", idle: false });
  await click("Open");
  await select("question");
  await click("Replace text");
  expect(document.body.textContent).toContain("Cannot confirm recall");
  expect(document.body.textContent).toContain("Work was stopped");
  expect(navigateSessionHistory).not.toHaveBeenCalled();
  expect(container?.querySelector("output")?.textContent).toBe("unsent text");
});

it("reports completed navigation without overwriting a draft after switching sessions", async () => {
  let finish!: (result: Awaited<ReturnType<typeof navigateSessionHistory>>) => void;
  vi.mocked(navigateSessionHistory).mockReturnValue(new Promise((resolve) => (finish = resolve)));
  await render();
  await click("Open");
  await select("question");
  await click("Replace text");
  await render({ ...session, sessionId: "other", sessionFile: "C:\\other.jsonl" });
  await act(async () =>
    finish({ sessionId: "session", status: "navigated", leafId: null, editorText: "Old text" }),
  );
  expect(container?.querySelector("output")?.textContent).toBe("unsent text");
  expect(toastForeground).toHaveBeenCalledWith(
    expect.stringContaining("Session: Original session"),
    "info",
  );
});

it("does not stop work when the session changes during draft confirmation", async () => {
  await render({ ...session, activity: "streaming", idle: false });
  await click("Open");
  await select("question");
  expect(document.body.textContent).toContain("Replace your unsent text with historical text?");
  await render({ ...session, sessionId: "other", sessionFile: "C:\\other.jsonl" });
  expect(stopConversationForHistory).not.toHaveBeenCalled();
  expect(navigateSessionHistory).not.toHaveBeenCalled();
});

it("reports a stopped session without redirecting the confirmation after a switch", async () => {
  let finishStop!: (result: Awaited<ReturnType<typeof stopConversationForHistory>>) => void;
  vi.mocked(stopConversationForHistory).mockReturnValue(
    new Promise((resolve) => (finishStop = resolve)),
  );
  await render({ ...session, activity: "streaming", idle: false });
  await click("Open");
  await select("question");
  await click("Replace text");
  await click("Edit");
  await act(async () => finishStop({ ok: true, stopped: true }));
  await render({ ...session, sessionId: "other", sessionFile: "C:\\other.jsonl" });
  expect(toastForeground).toHaveBeenCalledWith(
    expect.stringContaining("Work was stopped; draft kept. Session: Original session"),
    "info",
  );
  expect(navigateSessionHistory).not.toHaveBeenCalled();
});

it("identifies the stopped session when switching before Stop returns", async () => {
  let finishStop!: (result: Awaited<ReturnType<typeof stopConversationForHistory>>) => void;
  vi.mocked(stopConversationForHistory).mockReturnValue(
    new Promise((resolve) => (finishStop = resolve)),
  );
  await render({ ...session, activity: "streaming", idle: false });
  await click("Open");
  await select("question");
  await click("Replace text");
  await render({ ...session, sessionId: "other", sessionFile: "C:\\other.jsonl" });
  await act(async () => finishStop({ ok: true, stopped: true }));
  expect(toastForeground).toHaveBeenCalledWith(
    expect.stringMatching(/Work was stopped.*Session: Original session/),
    "error",
  );
  expect(navigateSessionHistory).not.toHaveBeenCalled();
});

it("offers summary instructions and cancels without replacing the draft", async () => {
  let finish!: (result: Awaited<ReturnType<typeof navigateSessionHistory>>) => void;
  vi.mocked(navigateSessionHistory).mockReturnValue(new Promise((resolve) => (finish = resolve)));
  vi.mocked(cancelHistorySummary).mockImplementation(async () => {
    finish({ sessionId: "session", status: "aborted", leafId: "answer" });
  });
  await render();
  await click("Open");
  await act(async () => document.querySelector<HTMLInputElement>("#history-summarize")!.click());
  expect(document.body.textContent).toContain("send conversation content");
  const instructions = document.querySelector<HTMLInputElement>("#history-summary-instructions")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
      instructions,
      "Keep decisions",
    );
    instructions.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await select("question");
  await click("Replace text");
  expect(navigateSessionHistory).toHaveBeenCalledWith({
    sessionId: "session",
    targetId: "question",
    expectedLeafId: "answer",
    summarize: true,
    customInstructions: "Keep decisions",
  });
  expect(document.activeElement?.textContent).toBe("Cancel summary");
  await click("Cancel summary");
  expect(cancelHistorySummary).toHaveBeenCalledWith("session");
  expect(announceForeground).toHaveBeenCalledWith("History summarization was canceled.");
  expect(announceForeground).not.toHaveBeenCalledWith("History summary cancellation requested.");
  expect(container?.querySelector("output")?.textContent).toBe("unsent text");
});

it("acknowledges a summary cancellation request while the summary is still running", async () => {
  let finish!: (result: Awaited<ReturnType<typeof navigateSessionHistory>>) => void;
  vi.mocked(navigateSessionHistory).mockReturnValue(new Promise((resolve) => (finish = resolve)));
  vi.mocked(cancelHistorySummary).mockResolvedValue();
  await render();
  await click("Open");
  await act(async () => document.querySelector<HTMLInputElement>("#history-summarize")!.click());
  await select("question");
  await click("Replace text");
  await click("Cancel summary");
  expect(announceForeground).toHaveBeenCalledWith("History summary cancellation requested.");
  expect(announceForeground).not.toHaveBeenCalledWith("History summarization was canceled.");
  await act(async () => finish({ sessionId: "session", status: "aborted", leafId: "answer" }));
  expect(announceForeground).toHaveBeenCalledWith("History summarization was canceled.");
});

it("reports a missing summary model without replacing the draft", async () => {
  vi.mocked(navigateSessionHistory).mockRejectedValue(
    new Error("No model available for summarization"),
  );
  await render();
  await click("Open");
  await act(async () => document.querySelector<HTMLInputElement>("#history-summarize")!.click());
  await select("question");
  await click("Replace text");
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
    "No model available for summarization",
  );
  expect(toastForeground).toHaveBeenCalledWith("No model available for summarization", "error");
  expect(document.querySelector('[role="dialog"] [role="alert"]')).toBeNull();
  expect(container?.querySelector("output")?.textContent).toBe("unsent text");
});

it("retries a failed history load without navigating or changing the draft", async () => {
  vi.mocked(loadSessionHistory).mockRejectedValueOnce(new Error("Cannot load history"));
  await render();
  await click("Open");
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Cannot load history");
  await click("Retry loading history");
  expect(document.querySelector("#history-question")).toBeTruthy();
  expect(loadSessionHistory).toHaveBeenCalledTimes(2);
  expect(navigateSessionHistory).not.toHaveBeenCalled();
  expect(container?.querySelector("output")?.textContent).toBe("unsent text");
});
