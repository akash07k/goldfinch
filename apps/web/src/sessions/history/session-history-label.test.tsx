// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { ConversationState, SessionHistory } from "contracts";
import { announceForeground } from "../../feedback/foreground-announcement";
import { toastForeground } from "../../feedback/foreground-toast";
import { SessionHistoryDialog } from "./session-history-dialog";
import { useSessionHistory } from "./use-session-history";
import { createSessionReferences } from "../session-references";
import { SessionReferencesProvider } from "../session-references-provider";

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
const initial: SessionHistory = {
  sessionId: "session",
  leafId: "answer",
  latestUserMessageId: "question",
  entries: [
    {
      id: "question",
      parentId: null,
      label: "user: Question",
      restoresText: true,
      searchText: "user Question",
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
let container: HTMLDivElement;
let root: Root;
let references = createSessionReferences();
const replaceDraft = vi.fn();

function Harness({ current = session }: { current?: Session }) {
  const history = useSessionHistory({
    session: current,
    active: true,
    editable: true,
    connected: true,
    switching: false,
    isSwitchPaused: () => false,
    readDraft: () => ({ text: "unsent draft", revision: 1 }),
    replaceDraft,
    messageBox: () => null,
    waitForReceipt: async () => {},
  });
  return (
    <>
      <button onClick={history.show}>Open</button>
      <output>unsent draft</output>
      <SessionHistoryDialog
        {...history}
        onClose={history.close}
        onSelect={history.select}
        onConfirm={history.answer}
        onSetLabel={history.setLabel}
      />
    </>
  );
}

async function render(current = session) {
  references.setConversation({
    type: "conversation-state",
    session: current,
    background:
      current.sessionId === session.sessionId
        ? []
        : [{ ...session, name: "Original session", waiting: false }],
  });
  await act(async () =>
    root.render(
      <SessionReferencesProvider references={references}>
        <Harness current={current} />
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

async function openActions(entryId: string) {
  const entry = document.getElementById(`history-${entryId}`);
  if (!entry) throw new Error(`Missing entry ${entryId}`);
  await act(async () =>
    entry.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })),
  );
}

async function chooseAction(label: string) {
  const action = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
    (item) => item.textContent === label,
  );
  if (!action) throw new Error(`Missing action ${label}`);
  await act(async () => action.click());
}

async function editLabel(text: string, save = () => click("Save label")) {
  await openActions("question");
  await chooseAction("Edit label (E)");
  const input = document.querySelector<HTMLInputElement>("#history-label");
  if (!input) throw new Error("Missing label input");
  expect(document.activeElement).toBe(input);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await save();
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  references = createSessionReferences();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

it("adds, edits, removes and reopens labels through the history API", async () => {
  let saved = initial;
  const requests: unknown[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, options: RequestInit) => {
      if (url === "/api/conversation/history") return Response.json(saved);
      if (url !== "/api/conversation/history/label") throw new Error(`Unexpected request ${url}`);
      if (typeof options.body !== "string") throw new Error("Missing JSON request body");
      const request = JSON.parse(options.body) as {
        targetId: string;
        expectedLeafId: string;
        label: string | null;
      };
      requests.push(request);
      expect(request.expectedLeafId).toBe(saved.leafId);
      const bookmark = request.label ?? undefined;
      const entry = saved.entries[0]!;
      saved = {
        ...saved,
        leafId: `change-${requests.length}`,
        entries: [
          {
            ...entry,
            bookmark,
            searchText: `${bookmark ?? ""} user Question`,
            filters: bookmark
              ? ["default", "no-tools", "user-only", "labeled-only", "all"]
              : ["default", "no-tools", "user-only", "all"],
          },
          ...saved.entries.slice(1),
          {
            id: `change-${requests.length}`,
            parentId: saved.leafId,
            label: "Label change",
            restoresText: false,
            searchText: "label change",
            filters: ["all"],
          },
        ],
      };
      return Response.json(saved);
    }),
  );
  await render();
  await click("Open");
  await vi.waitFor(() => expect(document.activeElement?.id).toBe("history-answer"));
  await act(async () =>
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Home", bubbles: true }),
    ),
  );
  expect(document.activeElement?.id).toBe("history-question");
  await editLabel("  milestone  ");
  await vi.waitFor(() =>
    expect(document.querySelector("#history-question")?.textContent).toContain("[milestone]"),
  );
  expect(requests[0]).toMatchObject({
    sessionId: "session",
    targetId: "question",
    expectedLeafId: "answer",
    label: "milestone",
  });
  await vi.waitFor(() => expect(document.activeElement?.id).toBe("history-question"));
  await click("Close");
  await click("Open");
  await vi.waitFor(() =>
    expect(document.querySelector("#history-question")?.textContent).toContain("[milestone]"),
  );
  const filter = document.querySelector<HTMLSelectElement>("#history-filter")!;
  await act(async () => {
    filter.value = "labeled-only";
    filter.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await act(async () => document.querySelector<HTMLElement>("#history-question")!.focus());
  await editLabel("updated", () =>
    act(async () =>
      document.querySelector<HTMLInputElement>("#history-label")!.form!.requestSubmit(),
    ),
  );
  await vi.waitFor(() =>
    expect(document.querySelector("#history-question")?.textContent).toContain("[updated]"),
  );
  await vi.waitFor(() => expect(document.activeElement?.id).toBe("history-question"));
  await openActions("question");
  await chooseAction("Remove label (R)");
  await vi.waitFor(() =>
    expect(document.body.textContent).toContain("No matching history entries."),
  );
  await vi.waitFor(() => expect(document.activeElement?.textContent).toBe("Close"));
  expect(requests[2]).toMatchObject({ label: null, targetId: "question" });
  expect(announceForeground).toHaveBeenCalledWith("History label removed.");
  expect(replaceDraft).not.toHaveBeenCalled();
  expect(container.querySelector("output")?.textContent).toBe("unsent draft");
});

it("keeps the label draft and reports stale history without changing the conversation draft", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) =>
      url === "/api/conversation/history"
        ? Response.json(initial)
        : Response.json(
            {
              error: {
                code: "history-label-failed",
                message: "History changed. Reopen the history tree.",
              },
            },
            { status: 409 },
          ),
    ),
  );
  await render();
  await click("Open");
  await vi.waitFor(() => expect(document.querySelector("#history-question")).not.toBeNull());
  await act(async () => document.querySelector<HTMLElement>("#history-question")!.focus());
  const item = document.getElementById("history-question");
  await editLabel("keep me");
  await vi.waitFor(() =>
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("History changed"),
  );
  expect(document.querySelector<HTMLInputElement>("#history-label")?.value).toBe("keep me");
  expect(container.querySelector("output")?.textContent).toBe("unsent draft");
  expect(replaceDraft).not.toHaveBeenCalled();
  await act(async () =>
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    ),
  );
  // The same row element: the tree was hidden during the edit, not rebuilt.
  await vi.waitFor(() => expect(document.activeElement).toBe(item));
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
});

it("reports a completed label for its original session after a session switch", async () => {
  let finish!: (response: Response) => void;
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) =>
      url === "/api/conversation/history"
        ? Promise.resolve(Response.json(initial))
        : new Promise<Response>((resolve) => (finish = resolve)),
    ),
  );
  await render();
  await click("Open");
  await vi.waitFor(() => expect(document.querySelector("#history-question")).not.toBeNull());
  await act(async () => document.querySelector<HTMLElement>("#history-question")!.focus());
  await editLabel("later");
  await render({ ...session, sessionId: "other", sessionFile: "C:\\other.jsonl" });
  await act(async () => finish(Response.json(initial)));
  expect(toastForeground).toHaveBeenCalledWith(
    "History label saved. Session: Original session",
    "info",
  );
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(container.querySelector("output")?.textContent).toBe("unsent draft");
});
