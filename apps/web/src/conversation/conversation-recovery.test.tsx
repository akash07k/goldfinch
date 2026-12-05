// @vitest-environment happy-dom
import { act } from "react";
import { createDraftRoot as createRoot, type DraftTestRoot } from "../test-support/draft-root";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { loadConversationSelection, loadSessionVisits } from "./conversation";
import { openConversation } from "./conversation";
import { sendConversation, stopConversation } from "./conversation";
import { ConversationView } from "./conversation-view";
import { HttpError } from "../platform/http";
import { toastForeground } from "../feedback/foreground-toast";
import { installQuitDraftBridge } from "../platform/quit-draft";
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
  stopConversation: vi.fn(),
}));
vi.mock("../platform/platform", () => ({ chooseWorkingDirectory: vi.fn() }));
vi.mock("../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
vi.mock("../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const saved = {
  cwd: "C:\\project",
  sessionFile: "C:\\saved.jsonl",
  persistence: "persisted" as const,
  draft: "saved draft",
};
const unsent = {
  cwd: "C:\\project",
  sessionFile: "C:\\unsent.jsonl",
  persistence: "unpersisted" as const,
  draft: "remembered draft",
};
const restored = { ...unsent, sessionFile: "C:\\fresh.jsonl", persistence: "uncertain" as const };

function session(sessionFile: string, sessionId: string) {
  return {
    sessionId,
    sessionFile,
    cwd: saved.cwd,
    status: "ready" as const,
    idle: true,
    inputs: [],
    diagnostics: [],
    entries: [],
  };
}

let root: DraftTestRoot | undefined;
let container: HTMLDivElement | undefined;
afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
  vi.resetAllMocks();
});

async function setup() {
  vi.mocked(loadSessionVisits).mockResolvedValue([]);
  vi.mocked(loadConversationSelection).mockResolvedValue(saved);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container, [saved, unsent, restored]);
  await act(async () =>
    root?.render(<ConversationView session={session(saved.sessionFile, "saved")} connected />),
  );
  await vi.waitFor(() => expect(container?.textContent).toContain("Open unsent draft"));
  const editor = container.querySelector("textarea");
  const button = [...container.querySelectorAll("button")].find((item) =>
    item.textContent?.includes("Open unsent draft"),
  );
  if (!editor || !button) throw new Error("Missing draft recovery controls");
  return { editor, button };
}

async function edit(editor: HTMLTextAreaElement, value: string) {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value");
  if (!descriptor?.set) throw new Error("Textarea value setter not found");
  await act(async () => {
    descriptor.set?.call(editor, value);
    editor.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("keeps the draft and offers reopening after a session is closed", async () => {
  const { editor } = await setup();
  vi.mocked(openConversation).mockResolvedValue({ sessionId: "saved" });
  await act(async () =>
    root?.render(
      <ConversationView
        session={{ ...session(saved.sessionFile, "saved"), status: "closed", idle: false }}
        connected
      />,
    ),
  );
  expect(editor.value).toBe(saved.draft);
  expect(container?.textContent).toContain("Conversation closed.");
  expect(
    [...container!.querySelectorAll("button")].some((item) => item.textContent === "Stop"),
  ).toBe(false);
  const reopen = [...container!.querySelectorAll("button")].find(
    (item) => item.textContent === "Reopen conversation",
  );
  if (!reopen) throw new Error("Missing reopen control");
  await act(async () => reopen.click());
  expect(openConversation).toHaveBeenCalledWith({ cwd: saved.cwd, sessionFile: saved.sessionFile });
});

it("keeps a failed extension command in the draft and reports possible side effects", async () => {
  const { editor } = await setup();
  await edit(editor, "/interact");
  vi.mocked(sendConversation).mockRejectedValue(
    new HttpError("Command failed; check before retrying.", 409, "prompt-rejected"),
  );
  await act(async () =>
    editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
  );
  expect(editor.value).toBe("/interact");
  expect(container?.textContent).toContain("check before retrying");
});

it("flushes the current draft before opening a remembered draft and focuses the new editor", async () => {
  const { editor, button } = await setup();
  root!.store.save({ ...restored, draft: "" });
  let finishOpen!: (value: { sessionId: string }) => void;
  vi.mocked(openConversation).mockImplementationOnce(() => {
    expect(root!.store.load(saved.sessionFile)?.draft).toBe("latest saved draft");
    return new Promise((resolve) => (finishOpen = resolve));
  });
  vi.mocked(loadConversationSelection).mockResolvedValue(restored);
  await edit(editor, "latest saved draft");
  await act(async () => button.click());
  expect(openConversation).toHaveBeenCalledOnce();
  expect(editor.readOnly).toBe(true);
  await edit(editor, "must not replace pending draft");
  expect(editor.value).toBe("latest saved draft");
  await act(async () => finishOpen({ sessionId: "fresh" }));
  await vi.waitFor(() =>
    expect(openConversation).toHaveBeenCalledWith({
      cwd: unsent.cwd,
      sessionFile: unsent.sessionFile,
    }),
  );
  await act(async () =>
    root?.render(<ConversationView session={session(restored.sessionFile, "fresh")} connected />),
  );
  await vi.waitFor(() => expect(container?.querySelector("textarea")?.value).toBe(unsent.draft));
  expect(root!.store.load(unsent.sessionFile)?.draft).toBe(unsent.draft);
  expect(root!.store.load(restored.sessionFile)?.draft).toBe(unsent.draft);
  expect(document.activeElement).toBe(container?.querySelector("textarea"));
});

it("allows switching during work and saves the draft before creating a session", async () => {
  const { editor } = await setup();
  const create = [...container!.querySelectorAll("button")].find(
    (item) => item.textContent === "New session",
  );
  if (!create) throw new Error("Missing new session control");
  await act(async () =>
    root?.render(
      <ConversationView
        session={{ ...session(saved.sessionFile, "saved"), idle: false }}
        connected
      />,
    ),
  );
  expect(create.disabled).toBe(false);
  await act(async () =>
    root?.render(
      <ConversationView
        session={{
          ...session(saved.sessionFile, "saved"),
          inputs: [{ sessionId: "saved", id: "request", method: "input", title: "Input" }],
        }}
        connected
      />,
    ),
  );
  expect(create.disabled).toBe(false);
  await act(async () =>
    root?.render(<ConversationView session={session(saved.sessionFile, "saved")} connected />),
  );
  vi.mocked(openConversation).mockImplementationOnce(async () => {
    expect(root!.store.load(saved.sessionFile)?.draft).toBe("keep this edit");
    return { sessionId: "fresh" };
  });
  root!.store.save({ ...restored, draft: "" });
  vi.mocked(loadConversationSelection).mockResolvedValue({ ...restored, draft: "" });
  await edit(editor, "keep this edit");
  await act(async () => create.click());
  const start = [...document.querySelectorAll("button")].find(
    (item) => item.textContent === "Start",
  );
  if (!start) throw new Error("Missing session start control");
  await act(async () => start.click());
  await vi.waitFor(() => expect(openConversation).toHaveBeenCalledWith({ cwd: saved.cwd }));
  await act(async () =>
    root?.render(<ConversationView session={session(restored.sessionFile, "fresh")} connected />),
  );
  await vi.waitFor(() => expect(container?.querySelector("textarea")?.value).toBe(""));
  expect(document.activeElement).toBe(container?.querySelector("textarea"));
});

it("flushes the current draft before opening a discovered session", async () => {
  const { editor } = await setup();
  const target = {
    id: "other",
    path: "C:\\other.jsonl",
    cwd: saved.cwd,
    name: "Other session",
    firstMessage: "",
    modified: "2026-01-01T00:00:00.000Z",
    messageCount: 1,
  };
  await act(async () =>
    root?.render(
      <ConversationView
        session={session(saved.sessionFile, "saved")}
        connected
        discovery={{
          type: "session-discovery",
          directories: [
            {
              cwd: saved.cwd,
              sessions: [target],
              today: [],
              yesterday: [],
              last7Days: [],
              last15Days: [],
              last30Days: [],
            },
          ],
          errors: [],
        }}
      />,
    ),
  );
  vi.mocked(openConversation).mockImplementationOnce(async () => {
    expect(root!.store.load(saved.sessionFile)?.draft).toBe("keep this edit");
    return { sessionId: target.id };
  });
  vi.mocked(loadConversationSelection).mockResolvedValue({
    ...saved,
    sessionFile: target.path,
    draft: "",
  });
  await edit(editor, "keep this edit");
  const item = document.getElementById(`session-${encodeURIComponent(target.path)}`);
  if (!item) throw new Error("Missing discovered session");
  await act(async () =>
    item.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
  );
  await vi.waitFor(() =>
    expect(openConversation).toHaveBeenCalledWith({ cwd: target.cwd, sessionFile: target.path }),
  );
});

it("keeps the current draft and does not switch if saving fails", async () => {
  const { editor, button } = await setup();
  vi.spyOn(root!.storage, "setItem").mockImplementation(() => {
    throw new Error("Disk unavailable");
  });
  await edit(editor, "keep this edit");
  await act(async () => button.click());
  await vi.waitFor(() => expect(container?.textContent).toContain("Disk unavailable"));
  expect(openConversation).not.toHaveBeenCalled();
  expect(editor.value).toBe("keep this edit");
});

it("clears the originating draft when admission succeeds after switching", async () => {
  const { editor, button } = await setup();
  let finishSend!: () => void;
  vi.mocked(sendConversation).mockReturnValueOnce(
    new Promise<void>((resolve) => (finishSend = resolve)),
  );
  vi.mocked(openConversation).mockResolvedValue({ sessionId: "fresh" });
  vi.mocked(loadConversationSelection).mockResolvedValue(restored);
  await act(async () =>
    editor.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  await act(async () => button.click());
  await vi.waitFor(() => expect(openConversation).toHaveBeenCalled());
  await act(async () =>
    root?.render(<ConversationView session={session(restored.sessionFile, "fresh")} connected />),
  );
  const other = container!.querySelector("textarea");
  expect(other?.value).toBe(restored.draft);
  await act(async () => finishSend());
  expect(root!.store.load(saved.sessionFile)?.draft).toBe("");
  expect(other?.value).toBe(restored.draft);
});

