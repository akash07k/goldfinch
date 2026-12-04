// @vitest-environment happy-dom
import { act } from "react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { createDraftRoot, type DraftTestRoot } from "../test-support/draft-root";
import { ConversationView } from "./conversation-view";
import {
  loadConversationSelection,
  loadSessionVisits,
  openConversation,
  sendConversation,
} from "./conversation";

vi.mock("../extensions/extension-editor-api", () => ({
  claimEditorAction: vi.fn(),
  acknowledgeEditorAction: vi.fn(),
}));
vi.mock("../../../desktop/src-tauri/bootstrap/local-editor-quit.js", () => ({
  finishLocalEditorQuit: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("./conversation", () => ({
  loadConversationSelection: vi.fn(),
  loadSessionVisits: vi.fn(),
  openConversation: vi.fn(),
  sendConversation: vi.fn(),
}));
vi.mock("../platform/platform", () => ({ chooseWorkingDirectory: vi.fn() }));
vi.mock("../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
vi.mock("../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const current = {
  cwd: "C:\\project",
  sessionFile: "C:\\current.jsonl",
  persistence: "uncertain" as const,
  draft: "current draft",
};
const missing = {
  ...current,
  sessionFile: "C:\\missing.jsonl",
  draft: "recover this text",
};
const created = { ...current, sessionFile: "C:\\new.jsonl", draft: "" };
let root: DraftTestRoot | undefined;
let container: HTMLDivElement | undefined;

afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

async function setup() {
  vi.mocked(loadSessionVisits).mockResolvedValue([]);
  vi.mocked(loadConversationSelection).mockResolvedValue(current);
  container = document.createElement("div");
  document.body.append(container);
  root = createDraftRoot(container, [current, missing]);
  await act(async () =>
    root?.render(
      <ConversationView
        connected
        session={{
          sessionId: "current",
          sessionFile: current.sessionFile,
          cwd: current.cwd,
          status: "ready",
          idle: true,
          inputs: [],
          diagnostics: [],
          entries: [],
        }}
      />,
    ),
  );
  const button = [...container.querySelectorAll("button")].find(
    (item) => item.textContent === "Copy draft to a new conversation",
  );
  if (!button) throw new Error("Missing draft copy control");
  return button;
}

it("copies an unavailable draft into a new conversation without sending or deleting it", async () => {
  const button = await setup();
  vi.mocked(openConversation).mockResolvedValue({ sessionId: "new" });
  vi.mocked(loadConversationSelection).mockResolvedValue(created);
  await act(async () => button.click());
  expect(openConversation).toHaveBeenCalledOnce();
  expect(openConversation).toHaveBeenCalledWith({ cwd: missing.cwd });
  expect(root!.store.load(missing.sessionFile)?.draft).toBe(missing.draft);
  expect(root!.store.load(created.sessionFile)?.draft).toBe(missing.draft);
  expect(root!.store.load(current.sessionFile)?.draft).toBe(current.draft);
  expect(sendConversation).not.toHaveBeenCalled();
  await act(async () =>
    root?.render(
      <ConversationView
        connected
        session={{
          sessionId: "new",
          sessionFile: created.sessionFile,
          cwd: created.cwd,
          status: "ready",
          idle: true,
          inputs: [],
          diagnostics: [],
          entries: [],
        }}
      />,
    ),
  );
  expect(container!.querySelector("textarea")?.value).toBe(missing.draft);
});

it("keeps both drafts when the new destination already contains text", async () => {
  const button = await setup();
  root!.store.save({ ...created, draft: "existing text" });
  vi.mocked(openConversation).mockResolvedValue({ sessionId: "new" });
  vi.mocked(loadConversationSelection).mockResolvedValue(created);
  await act(async () => button.click());
  expect(root!.store.load(missing.sessionFile)?.draft).toBe(missing.draft);
  expect(root!.store.load(created.sessionFile)?.draft).toBe("existing text");
  expect(container!.textContent).toContain("already has a draft");
});

it("reports a destination storage failure and leaves the source available", async () => {
  const button = await setup();
  const setItem = root!.storage.setItem.bind(root!.storage);
  vi.spyOn(root!.storage, "setItem").mockImplementation((key, value) => {
    if (key.startsWith("goldfinch:draft:") && key.includes("new.jsonl"))
      throw new Error("Storage full");
    setItem(key, value);
  });
  vi.mocked(openConversation).mockResolvedValue({ sessionId: "new" });
  vi.mocked(loadConversationSelection).mockResolvedValue(created);
  await act(async () => button.click());
  expect(root!.store.load(missing.sessionFile)?.draft).toBe(missing.draft);
  expect(root!.store.load(created.sessionFile)).toBeNull();
  expect(container!.textContent).toContain("Storage full");
  expect(sendConversation).not.toHaveBeenCalled();
});
