// @vitest-environment happy-dom
import { act } from "react";
import { createDraftRoot as createRoot, type DraftTestRoot } from "../test-support/draft-root";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { unavailable } from "../test-support/unavailable";
import { loadConversationSelection, loadSessionVisits } from "./conversation";
import { openConversation } from "./conversation";
import { sendConversation, stopConversation } from "./conversation";
import { ConversationView } from "./conversation-view";
import { HttpError } from "../platform/http";
import { toastForeground } from "../feedback/foreground-toast";
import { installQuitDraftBridge } from "../platform/quit-draft";
import { createLocalDrafts } from "../composer/draft/local-drafts";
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

it("offers only this frontend's local drafts for the selected backend", async () => {
  vi.mocked(loadSessionVisits).mockResolvedValue([]);
  vi.mocked(loadConversationSelection).mockResolvedValue(saved);
  vi.mocked(openConversation).mockResolvedValue({ sessionId: "session" });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container, [saved]);
  createLocalDrafts(root.storage, "backend", "other").save({
    ...saved,
    cwd: "C:\\other",
    sessionFile: "C:\\other.jsonl",
  });
  createLocalDrafts(root.storage, "another backend", "frontend").save({
    ...saved,
    cwd: "C:\\different-backend",
    sessionFile: "C:\\different-backend.jsonl",
  });
  root.store.save({ ...saved, cwd: "C:\\own", sessionFile: "C:\\own.jsonl" });
  await act(async () => root?.render(<ConversationView session={null} connected />));
  await vi.waitFor(() => expect(container?.textContent).toContain("Unsent draft in C:\\own."));
  expect(container.textContent).not.toContain("C:\\other");
  expect(container.textContent).not.toContain("C:\\different-backend");
});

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
  expect(unavailable(create)).toBe(false);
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
  expect(unavailable(create)).toBe(false);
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
  expect(toastForeground).toHaveBeenCalledWith(
    "Cannot switch conversations. Save the draft and try again.",
    "error",
  );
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

it("preserves newer edits when returning before the original send is admitted", async () => {
  const { editor, button } = await setup();
  let finishSend!: () => void;
  vi.mocked(sendConversation).mockReturnValueOnce(
    new Promise<void>((resolve) => (finishSend = resolve)),
  );
  vi.mocked(openConversation).mockResolvedValue({ sessionId: "fresh" });
  vi.mocked(loadConversationSelection).mockResolvedValue(restored);
  await act(async () =>
    editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
  );
  await act(async () => button.click());
  await vi.waitFor(() => expect(openConversation).toHaveBeenCalledOnce());
  await act(async () =>
    root?.render(<ConversationView session={session(restored.sessionFile, "fresh")} connected />),
  );
  vi.mocked(openConversation).mockResolvedValue({ sessionId: "saved" });
  vi.mocked(loadConversationSelection).mockResolvedValue(saved);
  const create = [...container!.querySelectorAll("button")].find(
    (item) => item.textContent === "New session",
  );
  if (!create) throw new Error("Missing session control");
  await act(async () => create.click());
  const start = [...document.querySelectorAll("button")].find(
    (item) => item.textContent === "Start",
  );
  if (!start) throw new Error("Missing session start control");
  await act(async () => start.click());
  await vi.waitFor(() => expect(openConversation).toHaveBeenCalledTimes(2));
  await act(async () =>
    root?.render(<ConversationView session={session(saved.sessionFile, "saved")} connected />),
  );
  const restoredEditor = container!.querySelector("textarea");
  if (!restoredEditor) throw new Error("Missing restored editor");
  await edit(restoredEditor, "newer edit");
  await act(async () => finishSend());
  expect(restoredEditor.value).toBe("newer edit");
  expect(root!.store.load(saved.sessionFile)?.draft).toBe("newer edit");
});

it.each([new HttpError("Prompt rejected", 409, "prompt-rejected"), new Error("Connection lost")])(
  "preserves and reports a background send failure",
  async (failure) => {
    const { editor, button } = await setup();
    let reject!: (error: Error) => void;
    vi.mocked(sendConversation).mockReturnValueOnce(
      new Promise<void>((_, fail) => (reject = fail)),
    );
    vi.mocked(openConversation).mockResolvedValue({ sessionId: "fresh" });
    vi.mocked(loadConversationSelection).mockResolvedValue(restored);
    await act(async () =>
      editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
    );
    await act(async () => button.click());
    await vi.waitFor(() => expect(openConversation).toHaveBeenCalledOnce());
    await act(async () =>
      root?.render(<ConversationView session={session(restored.sessionFile, "fresh")} connected />),
    );
    await act(async () => reject(failure));
    expect(root!.store.load(saved.sessionFile)?.draft).toBe(saved.draft);
    expect(toastForeground).toHaveBeenCalledWith(expect.stringContaining(failure.message), "error");
    if (!(failure instanceof HttpError))
      expect(toastForeground).toHaveBeenCalledWith(expect.stringContaining("uncertain"), "error");
  },
);

it("reports a background draft save failure after admission", async () => {
  const { editor, button } = await setup();
  let accept!: () => void;
  vi.mocked(sendConversation).mockReturnValueOnce(
    new Promise<void>((resolve) => (accept = resolve)),
  );
  vi.mocked(openConversation).mockResolvedValue({ sessionId: "fresh" });
  vi.mocked(loadConversationSelection).mockResolvedValue(restored);
  await act(async () =>
    editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
  );
  await act(async () => button.click());
  await vi.waitFor(() => expect(openConversation).toHaveBeenCalledOnce());
  await act(async () =>
    root?.render(<ConversationView session={session(restored.sessionFile, "fresh")} connected />),
  );
  vi.spyOn(root!.storage, "setItem").mockImplementation(() => {
    throw new Error("Disk unavailable");
  });
  await act(async () => accept());
  await vi.waitFor(() =>
    expect(toastForeground).toHaveBeenCalledWith(
      expect.stringContaining("Disk unavailable"),
      "error",
    ),
  );
});

it("settles an originating send during Quit after switching sessions", async () => {
  const { editor, button } = await setup();
  let reject!: (error: Error) => void;
  vi.mocked(sendConversation).mockReturnValueOnce(new Promise<void>((_, fail) => (reject = fail)));
  vi.mocked(stopConversation).mockImplementation(async () => {
    reject(new HttpError("Prompt stopped", 409, "prompt-rejected"));
  });
  vi.mocked(openConversation).mockResolvedValue({ sessionId: "fresh" });
  vi.mocked(loadConversationSelection).mockResolvedValue(restored);
  await act(async () =>
    editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
  );
  await act(async () => button.click());
  await vi.waitFor(() => expect(openConversation).toHaveBeenCalledOnce());
  await act(async () =>
    root?.render(<ConversationView session={session(restored.sessionFile, "fresh")} connected />),
  );
  const reply = vi.fn().mockResolvedValue(undefined);
  const dispose = installQuitDraftBridge(reply);
  try {
    await act(async () =>
      window.dispatchEvent(new CustomEvent("goldfinch:prepare-quit", { detail: "quit" })),
    );
    await act(async () =>
      window.dispatchEvent(new CustomEvent("goldfinch:settle-quit", { detail: "settle" })),
    );
    await vi.waitFor(() => expect(reply).toHaveBeenCalledWith("settle", null, []));
    expect(stopConversation).toHaveBeenCalledWith("saved");
    expect(root!.store.load(saved.sessionFile)?.draft).toBe(saved.draft);
  } finally {
    dispose();
  }
});

it("does not switch while Quit has paused the editor", async () => {
  const { editor, button } = await setup();
  const reply = vi.fn().mockResolvedValue(undefined);
  const dispose = installQuitDraftBridge(reply);
  try {
    await edit(editor, "latest draft");
    await act(async () =>
      window.dispatchEvent(new CustomEvent("goldfinch:prepare-quit", { detail: "quit" })),
    );
    await act(async () => button.click());
    await vi.waitFor(() => expect(reply).toHaveBeenCalledWith("quit", null, []));
    expect(openConversation).not.toHaveBeenCalled();
    expect(editor.value).toBe("latest draft");
    await act(async () =>
      window.dispatchEvent(new CustomEvent("goldfinch:release-quit", { detail: "quit" })),
    );
  } finally {
    dispose();
  }
});

it("settles a pending preflight only after Quit is confirmed and keeps its rejected draft", async () => {
  const { editor } = await setup();
  let reject!: (error: Error) => void;
  vi.mocked(sendConversation).mockReturnValue(new Promise<void>((_, fail) => (reject = fail)));
  vi.mocked(stopConversation).mockImplementation(async () => {
    reject(new HttpError("Prompt stopped before it was sent.", 409, "prompt-rejected"));
  });
  const reply = vi.fn().mockResolvedValue(undefined);
  const dispose = installQuitDraftBridge(reply);
  try {
    await act(async () =>
      editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
    );
    await act(async () =>
      window.dispatchEvent(new CustomEvent("goldfinch:prepare-quit", { detail: "quit" })),
    );
    expect(reply).toHaveBeenCalledWith("quit", null, []);
    expect(stopConversation).not.toHaveBeenCalled();
    await act(async () =>
      window.dispatchEvent(new CustomEvent("goldfinch:settle-quit", { detail: "settle" })),
    );
    expect(stopConversation).toHaveBeenCalledWith("saved");
    expect(reply).toHaveBeenCalledWith("settle", null, []);
    expect(editor.value).toBe(saved.draft);
    expect(root!.store.load(saved.sessionFile)?.draft).toBe(saved.draft);
  } finally {
    dispose();
  }
});

it("preserves newer edits when a send is accepted during the Quit dialog", async () => {
  const { editor } = await setup();
  let accept!: () => void;
  vi.mocked(sendConversation).mockReturnValue(new Promise<void>((resolve) => (accept = resolve)));
  const reply = vi.fn().mockResolvedValue(undefined);
  const dispose = installQuitDraftBridge(reply);
  try {
    await act(async () =>
      editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
    );
    await edit(editor, "newer edit");
    await act(async () =>
      window.dispatchEvent(new CustomEvent("goldfinch:prepare-quit", { detail: "quit" })),
    );
    await act(async () => accept());
    await act(async () =>
      window.dispatchEvent(new CustomEvent("goldfinch:settle-quit", { detail: "settle" })),
    );
    expect(reply).toHaveBeenCalledWith("settle", null, []);
    expect(stopConversation).not.toHaveBeenCalled();
    expect(editor.value).toBe("newer edit");
    expect(root!.store.load(saved.sessionFile)?.draft).toBe("newer edit");
  } finally {
    dispose();
  }
});

it("reports uncertain admission after preserving the draft, even if the request fails during the dialog", async () => {
  const { editor } = await setup();
  let reject!: (error: Error) => void;
  vi.mocked(sendConversation).mockReturnValue(new Promise<void>((_, fail) => (reject = fail)));
  const reply = vi.fn().mockResolvedValue(undefined);
  const dispose = installQuitDraftBridge(reply);
  try {
    await act(async () =>
      editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
    );
    await act(async () =>
      window.dispatchEvent(new CustomEvent("goldfinch:prepare-quit", { detail: "quit" })),
    );
    await act(async () => reject(new Error("Connection lost")));
    await act(async () =>
      window.dispatchEvent(new CustomEvent("goldfinch:settle-quit", { detail: "settle" })),
    );
    expect(reply).toHaveBeenCalledWith("settle", expect.stringContaining("send needs review"), []);
    expect(editor.value).toBe(saved.draft);
    expect(container?.textContent).toContain("Send admission is uncertain");
    expect(stopConversation).not.toHaveBeenCalled();
  } finally {
    dispose();
  }
});

it("blocks settlement if an accepted send cannot save the cleared draft", async () => {
  const { editor } = await setup();
  let accept!: () => void;
  vi.mocked(sendConversation).mockReturnValue(new Promise<void>((resolve) => (accept = resolve)));
  const reply = vi.fn().mockResolvedValue(undefined);
  const dispose = installQuitDraftBridge(reply);
  try {
    await act(async () =>
      editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
    );
    await act(async () =>
      window.dispatchEvent(new CustomEvent("goldfinch:prepare-quit", { detail: "quit" })),
    );
    vi.spyOn(root!.storage, "setItem").mockImplementation(() => {
      throw new Error("Disk unavailable");
    });
    await act(async () => accept());
    await act(async () =>
      window.dispatchEvent(new CustomEvent("goldfinch:settle-quit", { detail: "settle" })),
    );
    expect(reply).toHaveBeenCalledWith("settle", "Disk unavailable", []);
    expect(container?.textContent).toContain("Draft not saved");
  } finally {
    dispose();
  }
});

it("reports a Stop failure and preserves the pending draft", async () => {
  const { editor } = await setup();
  let reject!: (error: Error) => void;
  vi.mocked(sendConversation).mockReturnValue(new Promise<void>((_, fail) => (reject = fail)));
  vi.mocked(stopConversation).mockRejectedValue(new Error("Cannot stop the conversation"));
  const reply = vi.fn().mockResolvedValue(undefined);
  const dispose = installQuitDraftBridge(reply);
  try {
    await act(async () =>
      editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
    );
    await act(async () =>
      window.dispatchEvent(new CustomEvent("goldfinch:prepare-quit", { detail: "quit" })),
    );
    await act(async () =>
      window.dispatchEvent(new CustomEvent("goldfinch:settle-quit", { detail: "settle" })),
    );
    expect(reply).toHaveBeenCalledWith("settle", "Cannot stop the conversation", []);
    expect(editor.value).toBe(saved.draft);
  } finally {
    await act(async () => reject(new Error("Connection lost")));
    dispose();
  }
});
