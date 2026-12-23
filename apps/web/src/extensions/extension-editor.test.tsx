// @vitest-environment happy-dom
import { act } from "react";
import { createDraftRoot as createRoot, type DraftTestRoot } from "../test-support/draft-root";
import { afterEach, expect, it, vi } from "vite-plus/test";
import type { ConversationState, EditorAction } from "contracts";
import { ConversationDraft } from "../composer/conversation-draft";
import { acknowledgeEditorAction, claimEditorAction } from "./extension-editor-api";
import { toastForeground } from "../feedback/foreground-toast";
import { announceForeground } from "../feedback/foreground-announcement";
import { chooseAttachments } from "../platform/platform";
import { setRemoteController, setRemoteMode } from "../platform/http";

vi.mock("../conversation/conversation", () => ({
  acknowledgeQueueRecall: vi.fn(),
  loadCommandArguments: vi.fn().mockResolvedValue([]),
  loadSessionCommands: vi.fn().mockResolvedValue({ sessionId: "one", commands: [] }),
  loadSessionPaths: vi.fn().mockResolvedValue({ items: [], warnings: [] }),
  recallConversationQueues: vi.fn(),
  sendConversation: vi.fn(),
  stopConversation: vi.fn(),
}));
vi.mock("./extension-editor-api", () => ({
  acknowledgeEditorAction: vi.fn(),
  claimEditorAction: vi.fn(),
}));
vi.mock("../platform/platform", () => ({
  chooseAttachments: vi.fn(),
  clipboardFiles: vi.fn(),
  hasDesktop: () => true,
}));
vi.mock("../feedback/foreground-announcement", () => ({
  announceForeground: vi.fn(),
  isForeground: () => true,
}));
vi.mock("../feedback/foreground-toast", () => ({ toastForeground: vi.fn(() => true) }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const selection = {
  cwd: "C:\\project",
  sessionFile: "C:\\session.jsonl",
  persistence: "persisted" as const,
  draft: "hello world",
};
const ready: NonNullable<ConversationState["session"]> = {
  sessionId: "one",
  cwd: selection.cwd,
  sessionFile: selection.sessionFile,
  status: "ready",
  idle: true,
  inputs: [],
  diagnostics: [],
  entries: [],
};
let root: DraftTestRoot | undefined;
let container: HTMLDivElement | undefined;

async function render(
  active: boolean,
  actions: EditorAction[] = [],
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
      <ConversationDraft
        selection={currentSelection}
        active={active}
        editable={active}
        session={active ? ready : null}
        editorSession={{ sessionId: "one", editorActions: actions }}
        connected={connected}
        sendKey="enter"
        switching={false}
        registerSwitchDraft={() => () => {}}
        isSwitchPaused={() => false}
      />,
    ),
  );
}

function editor() {
  const node = container?.querySelector("textarea");
  if (!node) throw new Error("Missing editor");
  return node;
}

afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
  setRemoteMode(false);
  vi.resetAllMocks();
});

it("does not apply an update after the initiating connection changes", async () => {
  setRemoteMode(true);
  setRemoteController("first");
  let releaseClaim!: (status: "claimed") => void;
  vi.mocked(claimEditorAction).mockReturnValueOnce(
    new Promise((resolve) => (releaseClaim = resolve)),
  );
  vi.mocked(acknowledgeEditorAction).mockResolvedValue();
  await render(true);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
      editor(),
      "local edit",
    );
    editor().dispatchEvent(new Event("input", { bubbles: true }));
  });
  const action: EditorAction = { id: "a", method: "replace", text: "extension", status: "pending" };
  await render(true, [action]);
  expect(claimEditorAction).toHaveBeenCalledOnce();
  setRemoteController(undefined);
  await render(true, [action], selection, false);
  await act(async () => releaseClaim("claimed"));
  expect(editor().value).toBe("local edit");
  expect(acknowledgeEditorAction).not.toHaveBeenCalled();
  setRemoteController("second");
  await render(true, [action], { ...selection, draft: "backend edit" });
  expect(editor().value).toBe("local edit");
  expect(acknowledgeEditorAction).not.toHaveBeenCalled();
});

it("replaces newer composer text without removing attachments", async () => {
  vi.mocked(claimEditorAction).mockResolvedValue("claimed");
  vi.mocked(acknowledgeEditorAction).mockResolvedValue();
  vi.mocked(chooseAttachments).mockResolvedValue([
    { path: "C:\\project\\one.txt", size: 10, sizeError: null },
  ]);
  await render(true);
  const attach = [...container!.querySelectorAll("button")].find(
    (item) => item.textContent === "Attach files",
  );
  await act(async () => attach!.click());
  const descriptor = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value");
  await act(async () => {
    descriptor!.set!.call(editor(), "newer text");
    editor().dispatchEvent(new Event("input", { bubbles: true }));
  });
  await render(true, [{ id: "a", method: "replace", text: "extension", status: "pending" }]);
  expect(editor().value).toBe("extension");
  expect(container?.textContent).toContain("one.txt");
  expect(acknowledgeEditorAction).toHaveBeenCalledWith({ sessionId: "one", id: "a" });
  expect(announceForeground).toHaveBeenCalledWith("Extension editor update applied.");
});

it("pastes into the owning background draft at its last selection", async () => {
  vi.mocked(claimEditorAction).mockResolvedValue("claimed");
  vi.mocked(acknowledgeEditorAction).mockResolvedValue();
  await render(true);
  await act(async () => {
    editor().focus();
    editor().setSelectionRange(6, 11);
    document.dispatchEvent(new Event("selectionchange", { bubbles: true }));
  });
  await render(false, [{ id: "a", method: "paste", text: "Pi", status: "pending" }]);
  await render(true);
  expect(editor().value).toBe("hello Pi");
  expect(root!.store.load(selection.sessionFile)?.draft).toBe("hello Pi");
  expect(toastForeground).not.toHaveBeenCalled();
  expect(announceForeground).not.toHaveBeenCalledWith("Extension editor update applied.");
});

it("reports an unavailable background selection rather than guessing", async () => {
  vi.mocked(claimEditorAction).mockResolvedValue("claimed");
  vi.mocked(acknowledgeEditorAction).mockResolvedValue();
  await render(false, [{ id: "a", method: "paste", text: "Pi", status: "pending" }]);
  expect(acknowledgeEditorAction).toHaveBeenCalledWith({
    sessionId: "one",
    id: "a",
    error: expect.stringContaining("caret position is unavailable"),
  });
  await render(true);
  expect(editor().value).toBe("hello world");
  expect(container?.textContent).toContain("caret position is unavailable");
  expect(container?.querySelector('[role="status"]')).toBeNull();
  expect(toastForeground).toHaveBeenCalledWith(
    expect.stringContaining("caret position is unavailable"),
    "error",
  );
  await render(true, [{ id: "b", method: "replace", text: "extension", status: "pending" }]);
  expect(editor().value).toBe("extension");
  expect(container?.textContent).not.toContain("caret position is unavailable");
});

it("retries a failed draft save before acknowledging the editor update", async () => {
  vi.mocked(claimEditorAction).mockResolvedValue("claimed");
  vi.mocked(acknowledgeEditorAction).mockResolvedValue();
  await render(true);
  const save = vi
    .spyOn(root!.storage, "setItem")
    .mockImplementationOnce(() => {
      throw new Error("Disk unavailable");
    })
    .mockImplementationOnce(() => {
      throw new Error("Still unavailable");
    });
  await render(true, [{ id: "a", method: "replace", text: "extension", status: "pending" }]);
  expect(editor().value).toBe("extension");
  expect(container?.textContent).toContain("Disk unavailable");
  expect(container?.querySelector('[role="alert"]')).toBeNull();
  expect(toastForeground).toHaveBeenCalledExactlyOnceWith(
    "Draft not saved: Disk unavailable",
    "error",
  );
  expect(acknowledgeEditorAction).not.toHaveBeenCalled();
  const retry = () => {
    const button = [...container!.querySelectorAll("button")].find(
      (item) => item.textContent === "Retry editor update",
    );
    if (!button) throw new Error("Missing editor retry");
    button.click();
  };
  await act(async () => retry());
  expect(editor().value).toBe("extension");
  expect(container?.textContent).toContain("Still unavailable");
  expect(acknowledgeEditorAction).not.toHaveBeenCalled();
  await act(async () => retry());
  expect(save).toHaveBeenCalledTimes(3);
  expect(acknowledgeEditorAction).toHaveBeenCalledWith({ sessionId: "one", id: "a" });
  expect(claimEditorAction).toHaveBeenCalledTimes(1);
});

it("retries a failed acknowledgement without applying the edit twice", async () => {
  vi.mocked(claimEditorAction).mockResolvedValue("claimed");
  await render(true);
  const save = vi.spyOn(root!.storage, "setItem");
  vi.mocked(acknowledgeEditorAction)
    .mockRejectedValueOnce(new Error("Acknowledgement failed"))
    .mockResolvedValue();
  await render(true, [{ id: "a", method: "replace", text: "extension", status: "pending" }]);
  expect(container?.textContent).toContain("Acknowledgement failed");
  expect(container?.querySelector('[role="alert"]')).toBeNull();
  expect(toastForeground).toHaveBeenCalledExactlyOnceWith(
    "Acknowledgement failed Check the draft before retrying.",
    "error",
  );
  expect(editor().value).toBe("extension");
  const retry = [...container!.querySelectorAll("button")].find(
    (item) => item.textContent === "Retry editor update",
  );
  if (!retry) throw new Error("Missing editor retry");
  await act(async () => retry.click());
  expect(editor().value).toBe("extension");
  expect(save).toHaveBeenCalledTimes(1);
  expect(claimEditorAction).toHaveBeenCalledTimes(1);
  expect(acknowledgeEditorAction).toHaveBeenCalledTimes(2);
});

it("notifies an inactive session when claiming its editor update fails", async () => {
  vi.mocked(claimEditorAction)
    .mockRejectedValueOnce(new Error("Claim failed"))
    .mockResolvedValue("claimed");
  vi.mocked(acknowledgeEditorAction).mockResolvedValue();
  const action: EditorAction = { id: "a", method: "replace", text: "extension", status: "pending" };
  await render(false, [action]);
  expect(toastForeground).toHaveBeenCalledWith(expect.stringContaining("Claim failed"), "error");
  expect(acknowledgeEditorAction).not.toHaveBeenCalled();
  await render(true, [action]);
  expect(editor().value).toBe("hello world");
  const retry = [...container!.querySelectorAll("button")].find(
    (item) => item.textContent === "Retry editor update",
  );
  if (!retry) throw new Error("Missing editor retry");
  await act(async () => retry.click());
  expect(editor().value).toBe("extension");
  expect(acknowledgeEditorAction).toHaveBeenCalledWith({ sessionId: "one", id: "a" });
});

it("reports an uncertain update and a failed review without reapplying it", async () => {
  vi.mocked(claimEditorAction).mockResolvedValue("uncertain");
  vi.mocked(acknowledgeEditorAction).mockRejectedValueOnce(new Error("Cannot confirm review"));
  const action: EditorAction = { id: "a", method: "replace", text: "extension", status: "claimed" };
  await render(true, [action]);
  expect(container?.textContent).toContain("may already have been applied");
  expect(container?.querySelector('[role="alert"]')).toBeNull();
  expect(toastForeground).toHaveBeenCalledWith(
    "An extension editor update may already have been applied in another draft. Review it before resolving.",
    "error",
  );
  const review = [...container!.querySelectorAll("button")].find(
    (item) => item.textContent === "I reviewed this update",
  );
  if (!review) throw new Error("Missing editor review");
  await act(async () => review.click());
  expect(toastForeground).toHaveBeenLastCalledWith("Cannot confirm review", "error");
  expect(editor().value).toBe("hello world");
  vi.mocked(acknowledgeEditorAction).mockResolvedValue();
  review.focus();
  await act(async () => review.click());
  expect(announceForeground).toHaveBeenCalledWith("Extension editor update dismissed.");
  expect(review.isConnected).toBe(false);
  expect(document.activeElement).toBe(editor());
});
