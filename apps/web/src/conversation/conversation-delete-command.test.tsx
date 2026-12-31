// @vitest-environment happy-dom
import { act } from "react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { createLocalDrafts } from "../composer/draft/local-drafts";
import { setRemoteController, setRemoteMode } from "../platform/http";
import { createDraftRoot } from "../test-support/draft-root";
import { loadConversationSelection, loadSessionVisits } from "./conversation";
import { ConversationView } from "./conversation-view";

vi.mock("./conversation", () => ({
  acknowledgeQueueRecall: vi.fn(),
  loadCommandArguments: vi.fn().mockResolvedValue([]),
  loadConversationSelection: vi.fn(),
  loadSessionCommands: vi.fn().mockResolvedValue({ sessionId: "one", commands: [] }),
  loadSessionPaths: vi.fn().mockResolvedValue({ items: [], warnings: [] }),
  loadSessionVisits: vi.fn(),
  openConversation: vi.fn(),
  sendConversation: vi.fn(),
  stopConversation: vi.fn(),
}));
vi.mock("../feedback/foreground-announcement", () => ({
  announceForeground: vi.fn(),
  isForeground: () => true,
}));
vi.mock("../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
vi.mock("../questions/question-recovery-api", () => ({
  loadQuestionRecovery: vi.fn().mockResolvedValue({ records: [], unreadable: 0 }),
  dismissQuestionRecovery: vi.fn(),
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const selection = {
  cwd: "C:\\project",
  sessionFile: "C:\\sessions\\one.jsonl",
  persistence: "unpersisted" as const,
  draft: "",
};
const session = {
  sessionId: "one",
  cwd: selection.cwd,
  sessionFile: selection.sessionFile,
  status: "ready" as const,
  idle: true,
  inputs: [],
  diagnostics: [],
  entries: [],
};
let cleanup: (() => Promise<void>) | undefined;

function requestAction(options: RequestInit) {
  if (typeof options.body !== "string") throw new Error("Missing request body.");
  return (JSON.parse(options.body) as { action: string }).action;
}

afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
  sessionStorage.removeItem("goldfinch.session-deletion-cleanup");
  delete window.__TAURI__;
  setRemoteMode(false);
  setRemoteController(undefined);
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

async function setup(unsaved: boolean, remote = false) {
  setRemoteMode(remote);
  if (remote) setRemoteController("controller");
  vi.mocked(loadConversationSelection).mockResolvedValue(selection);
  vi.mocked(loadSessionVisits).mockResolvedValue([]);
  const invoke = vi
    .fn()
    .mockImplementation(async (command: string) =>
      command.endsWith("choose_attachments")
        ? [{ path: "C:\\project\\one.txt", size: 10, sizeError: null }]
        : command.endsWith("begin_deletion_decision")
          ? "decision"
          : command.endsWith("recycle_session")
            ? { outcome: "recycled" }
            : undefined,
    );
  window.__TAURI__ = { core: { invoke } };
  const fetch = vi.fn(async (_url: string, options: RequestInit) => {
    const action = requestAction(options);
    return new Response(
      JSON.stringify(
        action === "prepare"
          ? { token: "prepared", unsaved }
          : action === "status"
            ? { status: "ready" }
            : { ok: true },
      ),
    );
  });
  vi.stubGlobal("fetch", fetch);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createDraftRoot(container, [selection]);
  cleanup = async () => {
    await act(async () => root.unmount());
    container.remove();
  };
  await act(async () => root.render(<ConversationView session={session} connected />));
  return { container, root, invoke, fetch };
}

async function command(container: HTMLElement, value = "/delete") {
  const editor = container.querySelector("textarea");
  if (!editor) throw new Error("Missing composer");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
      editor,
      value,
    );
    editor.dispatchEvent(new Event("input", { bubbles: true }));
    editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
}

it("confirms before discarding an unsaved session and preserves another frontend's draft", async () => {
  const { container, root, invoke, fetch } = await setup(true);
  const other = createLocalDrafts(root.storage, "backend", "other");
  other.save({ ...selection, draft: "another frontend's draft" });
  const attach = [...container.querySelectorAll("button")].find(
    (item) => item.textContent === "Attach files",
  );
  if (!attach) throw new Error("Missing attachment picker");
  await act(async () => attach.click());
  await command(container);
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
  expect(dialog?.textContent).toContain("If no history file exists");
  expect(container.textContent).toContain("one.txt");
  expect(fetch).not.toHaveBeenCalled();
  const form = dialog?.querySelector("form");
  if (!form) throw new Error("Missing confirmation form");
  await act(async () =>
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
  expect(fetch.mock.calls.map(([, options]) => requestAction(options))).toEqual([
    "prepare",
    "status",
    "discard-unsaved",
  ]);
  expect(invoke.mock.calls.some(([name]) => name.endsWith("recycle_session"))).toBe(false);
  expect(container.querySelector("textarea")).toBeNull();
  expect(root.store.load(selection.sessionFile)?.draft).toBe("");
  expect(other.load(selection.sessionFile)?.draft).toBe("another frontend's draft");
});

it("keeps attachments when deletion is canceled", async () => {
  const { container, fetch } = await setup(true);
  const attach = [...container.querySelectorAll("button")].find(
    (item) => item.textContent === "Attach files",
  );
  if (!attach) throw new Error("Missing attachment picker");
  await act(async () => attach.click());
  await command(container);
  const cancel = [...document.querySelectorAll("button")].find(
    (item) => item.textContent === "Cancel",
  );
  if (!cancel) throw new Error("Missing cancel button");
  await act(async () => cancel.click());
  expect(container.textContent).toContain("one.txt");
  expect(container.querySelector("textarea")).not.toBeNull();
  expect(fetch).not.toHaveBeenCalled();
});

it("uses the existing Recycle Bin flow for a saved session", async () => {
  const { container, invoke, fetch } = await setup(false);
  await command(container);
  const recycle = document.querySelector<HTMLInputElement>("#session-recycle");
  expect(recycle?.checked).toBe(true);
  const form = document.querySelector('[role="dialog"] form');
  if (!form) throw new Error("Missing confirmation form");
  await act(async () =>
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
  expect(invoke.mock.calls.some(([name]) => name.endsWith("recycle_session"))).toBe(true);
  expect(fetch.mock.calls.map(([, options]) => requestAction(options))).toEqual([
    "prepare",
    "status",
  ]);
  expect(container.querySelector("textarea")).toBeNull();
});

it("keeps the draft and releases the reservation if an unsaved session gains history", async () => {
  const { container, fetch } = await setup(true);
  fetch.mockImplementation(async (_url: string, options: RequestInit) => {
    const action = requestAction(options);
    if (action === "discard-unsaved")
      return new Response(
        JSON.stringify({
          error: { code: "deletion-operation-failed", message: "History appeared" },
        }),
        {
          status: 422,
        },
      );
    return new Response(
      JSON.stringify(
        action === "prepare"
          ? { token: "prepared", unsaved: true }
          : action === "status"
            ? { status: "ready" }
            : { ok: true },
      ),
    );
  });
  const attach = [...container.querySelectorAll("button")].find(
    (item) => item.textContent === "Attach files",
  );
  if (!attach) throw new Error("Missing attachment picker");
  await act(async () => attach.click());
  await command(container);
  const form = document.querySelector('[role="dialog"] form');
  if (!form) throw new Error("Missing confirmation form");
  await act(async () =>
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("History appeared");
  expect(container.textContent).toContain("one.txt");
  expect(container.querySelector("textarea")).not.toBeNull();
  expect(fetch.mock.calls.map(([, options]) => requestAction(options))).toEqual([
    "prepare",
    "status",
    "discard-unsaved",
    "status",
    "dismiss",
  ]);
});

it.each(["connection loss", "unrecognized rejection"])(
  "keeps an uncertain unsaved deletion after %s until it is reviewed",
  async (failure) => {
    const { container, fetch } = await setup(true);
    fetch.mockImplementation(async (_url: string, options: RequestInit) => {
      const action = requestAction(options);
      if (action === "discard-unsaved") {
        if (failure === "connection loss") throw new TypeError("Connection lost");
        return new Response(JSON.stringify({ error: { code: "other", message: "Failed" } }), {
          status: 422,
        });
      }
      return new Response(
        JSON.stringify(
          action === "prepare"
            ? { token: "prepared", unsaved: true }
            : action === "status"
              ? { status: "ready" }
              : { ok: true },
        ),
      );
    });
    await command(container);
    const form = document.querySelector('[role="dialog"] form');
    if (!form) throw new Error("Missing confirmation form");
    await act(async () =>
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      "The deletion outcome may be uncertain",
    );
    expect(container.querySelector("textarea")).not.toBeNull();
    expect(fetch.mock.calls.map(([, options]) => requestAction(options))).toEqual([
      "prepare",
      "status",
      "discard-unsaved",
      "status",
    ]);
  },
);

it("preserves the remote deletion restriction and rejects arguments", async () => {
  const { container, fetch } = await setup(false, true);
  await command(container, "/delete extra");
  expect(container.textContent).toContain("/delete takes no arguments.");
  expect(container.querySelector("textarea")?.value).toBe("/delete extra");
  await command(container);
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
    "Remote session deletion unavailable",
  );
  expect(fetch).not.toHaveBeenCalled();
});
