// @vitest-environment happy-dom
import { act } from "react";
import { createDraftRoot as createRoot } from "../test-support/draft-root";
import { afterEach, expect, it, vi } from "vite-plus/test";
import {
  createSessionBranch,
  loadConversationSelection,
  loadSessionCommands,
  loadSessionVisits,
  openConversation,
  prepareConversationImport,
  releaseClearedSession,
} from "./conversation";
import { ConversationView } from "./conversation-view";
import { toastForeground } from "../feedback/foreground-toast";

vi.mock("./conversation", () => ({
  createSessionBranch: vi.fn(),
  loadConversationSelection: vi.fn(),
  loadSessionCommands: vi.fn(),
  loadSessionVisits: vi.fn(),
  openConversation: vi.fn(),
  prepareConversationImport: vi.fn(),
  releaseClearedSession: vi.fn(),
}));
vi.mock("../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
vi.mock("../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const selection = {
  cwd: "C:\\project",
  sessionFile: "C:\\source.jsonl",
  persistence: "persisted" as const,
  draft: "",
};
const destination = { cwd: selection.cwd, sessionFile: "C:\\destination.jsonl" };
const session = {
  sessionId: "source",
  cwd: selection.cwd,
  sessionFile: selection.sessionFile,
  status: "ready" as const,
  idle: true,
  inputs: [],
  diagnostics: [],
  entries: [],
};
let dispose: (() => Promise<void>) | undefined;
afterEach(async () => {
  await dispose?.();
  dispose = undefined;
  vi.resetAllMocks();
});

async function setup() {
  vi.mocked(loadConversationSelection).mockResolvedValue(selection);
  vi.mocked(loadSessionCommands).mockResolvedValue({ sessionId: "source", commands: [] });
  vi.mocked(loadSessionVisits).mockResolvedValue([]);
  vi.mocked(openConversation).mockRejectedValue(new Error("Cannot open destination"));
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  dispose = async () => {
    await act(async () => root.unmount());
    container.remove();
  };
  await act(async () => root.render(<ConversationView session={session} connected />));
  const editor = container.querySelector<HTMLTextAreaElement>("#conversation-draft");
  if (!editor) throw new Error("Missing composer");
  return {
    container,
    submit: async (command: string) => {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
          editor,
          command,
        );
        editor.dispatchEvent(new Event("input", { bubbles: true }));
        editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      });
    },
  };
}

it("reports a created branch that cannot be opened once", async () => {
  vi.mocked(createSessionBranch).mockResolvedValue({
    status: "created",
    sessionId: "destination",
    ...destination,
  });
  const { container, submit } = await setup();
  await submit("/clone");
  expect(openConversation).toHaveBeenCalledWith(destination);
  expect(toastForeground).toHaveBeenCalledExactlyOnceWith(
    "Session created in the background, but could not be opened.",
    "error",
  );
  expect(container.textContent).toContain("Cannot open destination");
  // The source conversation still works, so no startup recovery actions apply to it.
  expect(
    [...container.querySelectorAll("button")].map((button) => button.textContent),
  ).not.toContain("Retry");
  expect(container.textContent).not.toContain("Start a different conversation");
});

it("does not release the source when a clear destination cannot be opened", async () => {
  vi.mocked(createSessionBranch).mockResolvedValue({
    status: "created",
    sessionId: "destination",
    ...destination,
  });
  const { submit } = await setup();
  await submit("/clear");
  expect(openConversation).toHaveBeenCalledWith(destination);
  expect(releaseClearedSession).not.toHaveBeenCalled();
});

it("reports an import that cannot be opened once", async () => {
  vi.mocked(prepareConversationImport).mockResolvedValue(destination);
  const { container, submit } = await setup();
  await submit("/import C:\\imports\\one.jsonl");
  const confirm = [...document.querySelectorAll("button")].find(
    (button) => button.textContent === "Import session",
  );
  if (!confirm) throw new Error("Missing import confirmation");
  await act(async () => confirm.click());
  expect(openConversation).toHaveBeenCalledWith(destination);
  expect(toastForeground).toHaveBeenCalledExactlyOnceWith(
    `Cannot send in session Unavailable session: Cannot open the import. Check ${destination.sessionFile} before retrying.`,
    "error",
  );
  expect(container.textContent).toContain("Cannot open destination");
});
