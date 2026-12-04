import { act } from "react";
import { createDraftRoot as createRoot, type DraftTestRoot } from "../../test-support/draft-root";
import { afterEach, beforeEach, vi } from "vite-plus/test";
import type { ConversationSelection, ConversationState } from "contracts";
import { ConversationDraft } from "../conversation-draft";
import {
  loadSessionHistory,
  navigateSessionHistory,
  sendConversation,
} from "../../conversation/conversation";
import {
  chooseAttachments,
  clipboardFiles,
  hasDesktop,
  type AttachmentFile,
  type ClipboardFile,
} from "../../platform/platform";
import type { SessionControlHandler } from "../../platform/desktop-commands";

vi.mock("../../platform/platform", () => ({
  chooseAttachments: vi.fn(),
  clipboardFiles: vi.fn(),
  hasDesktop: vi.fn(),
}));
vi.mock("../../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
vi.mock("../../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
vi.mock("../../conversation/conversation", () => ({
  acknowledgeQueueRecall: vi.fn(),
  loadCommandArguments: vi.fn().mockResolvedValue([]),
  loadSessionCommands: vi.fn().mockResolvedValue({ sessionId: "session", commands: [] }),
  loadSessionPaths: vi.fn().mockResolvedValue({ items: [], warnings: [] }),
  loadSessionHistory: vi.fn(),
  navigateSessionHistory: vi.fn(),
  recallConversationQueues: vi.fn(),
  sendConversation: vi.fn(),
  stopConversation: vi.fn(),
  stopConversationForHistory: vi.fn(),
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

export const selection: ConversationSelection = {
  cwd: "C:\\project",
  sessionFile: "C:\\session.jsonl",
  persistence: "persisted",
  draft: "",
};
const session: NonNullable<ConversationState["session"]> = {
  sessionId: "session",
  cwd: selection.cwd,
  sessionFile: selection.sessionFile,
  status: "ready",
  activity: "idle",
  idle: true,
  inputs: [],
  diagnostics: [],
  entries: [],
};
let root: DraftTestRoot | undefined;
export let container: HTMLDivElement | undefined;

export async function render(active = true, onSessionControl?: SessionControlHandler) {
  if (!container) {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container, [selection]);
  }
  await act(async () =>
    root?.render(
      <ConversationDraft
        selection={selection}
        active={active}
        editable={active}
        session={active ? session : null}
        connected
        sendKey="enter"
        switching={false}
        registerSwitchDraft={() => () => {}}
        isSwitchPaused={() => false}
        onSessionControl={onSessionControl}
      />,
    ),
  );
}

export function button(name: string) {
  const found = [...document.querySelectorAll("button")].find((item) => item.textContent === name);
  if (!found) throw new Error(`Missing button: ${name}`);
  return found;
}

export async function click(name: string) {
  await act(async () => button(name).click());
}

export async function selectHistory(id: string) {
  const entry = document.querySelector<HTMLElement>(`#history-${id}`);
  if (!entry) throw new Error(`Missing entry: ${id}`);
  await act(async () =>
    entry.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
  );
}

beforeEach(() => {
  vi.mocked(chooseAttachments).mockResolvedValue([attachmentFile("C:\\project\\one.txt")]);
  vi.mocked(clipboardFiles).mockResolvedValue([]);
  vi.mocked(hasDesktop).mockReturnValue(true);
  vi.mocked(sendConversation).mockResolvedValue();
  vi.mocked(loadSessionHistory).mockResolvedValue({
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
  });
  vi.mocked(navigateSessionHistory).mockResolvedValue({
    sessionId: "session",
    status: "navigated",
    leafId: null,
    editorText: "Old text",
  });
});

export function paste(files: File[], text = "") {
  const editor = container?.querySelector("textarea");
  if (!editor) throw new Error("Missing editor");
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", {
    value: { files, types: text ? ["text/plain", "Files"] : ["Files"] },
  });
  editor.dispatchEvent(event);
  return event;
}

export function attachmentFile(path: string, size = 54 * 1024): AttachmentFile {
  return { path, size, sizeError: null };
}

export function clipboardFile(path: string, digest: string | null = null): ClipboardFile {
  return {
    ...attachmentFile(path),
    digest,
    comparisonError: null,
  };
}

export const abcDigest = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";

afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
  vi.resetAllMocks();
});
