import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, vi } from "vite-plus/test";
import type { ComposerSendKey, ConversationState } from "contracts";
import {
  loadCommandArguments,
  loadSessionCommands,
  loadSessionPaths,
  sendConversation,
} from "../conversation/conversation";
import { hasVisualLine } from "./completion/composer-caret-lines";
import { createLocalDrafts } from "./draft/local-drafts";
import { memoryStorage } from "../test-support/memory-storage";
import { renderComposer } from "./composer-integration.fixture";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

export const selection = {
  cwd: "C:\\project",
  sessionFile: "C:\\session.jsonl",
  persistence: "persisted" as const,
  draft: "",
};
export const session: NonNullable<ConversationState["session"]> = {
  sessionId: "session",
  cwd: selection.cwd,
  sessionFile: selection.sessionFile,
  status: "ready",
  idle: true,
  inputs: [],
  diagnostics: [],
  entries: [],
};
let root: Root;
export let container: HTMLDivElement;
export let drafts: ReturnType<typeof createLocalDrafts>;
export let storage: Storage;

export async function render(sendKey: ComposerSendKey = "enter", current = session) {
  if (!container) {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  }
  return renderComposer(root, container, drafts, selection, current, sendKey);
}

beforeEach(() => {
  storage = memoryStorage();
  drafts = createLocalDrafts(storage, "backend", "frontend");
  vi.mocked(hasVisualLine).mockImplementation((editor, direction) =>
    direction === "up"
      ? editor.value.slice(0, editor.selectionStart).includes("\n")
      : editor.value.slice(editor.selectionEnd).includes("\n"),
  );
  vi.mocked(sendConversation).mockResolvedValue();
  vi.mocked(loadSessionCommands).mockResolvedValue({
    sessionId: "session",
    commands: [
      { name: "tree", source: "builtin" },
      { name: "fixture", source: "extension" },
    ],
  });
  vi.mocked(loadSessionPaths).mockResolvedValue({ items: [], warnings: [] });
  vi.mocked(loadCommandArguments).mockResolvedValue([]);
});

afterEach(async () => {
  if (root) await act(async () => root.unmount());
  container?.remove();
  container = undefined!;
  root = undefined!;
  vi.resetAllMocks();
});
