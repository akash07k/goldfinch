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

