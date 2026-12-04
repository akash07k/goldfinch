// @vitest-environment happy-dom
import { act } from "react";
import { createDraftRoot as createRoot } from "../../test-support/draft-root";
import { expect, it, vi } from "vite-plus/test";
import type { ConversationSelection, ConversationState } from "contracts";
import { ConversationDraft } from "../../composer/conversation-draft";
import { LocalDraftRecovery } from "../../composer/draft/local-draft-recovery";
import {
  DeletionDraftSaveFailure,
  isDeletionDraftPaused,
  pauseDeletionDraft,
} from "./deletion-draft";
import { toastForeground } from "../../feedback/foreground-toast";
import { chooseAttachments } from "../../platform/platform";
import { sendConversation } from "../../conversation/conversation";

vi.mock("../../conversation/conversation", () => ({
  acknowledgeQueueRecall: vi.fn(),
  loadCommandArguments: vi.fn().mockResolvedValue([]),
  loadSessionCommands: vi.fn().mockResolvedValue({ sessionId: "one", commands: [] }),
  loadSessionPaths: vi.fn().mockResolvedValue({ items: [], warnings: [] }),
  recallConversationQueues: vi.fn(),
  sendConversation: vi.fn(),
  stopConversation: vi.fn(),
}));
vi.mock("../../platform/platform", () => ({
  chooseAttachments: vi.fn(),
  clipboardFiles: vi.fn(),
}));
vi.mock("../../feedback/foreground-announcement", () => ({
  announceForeground: vi.fn(),
  isForeground: () => true,
}));
vi.mock("../../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const one: ConversationSelection = {
  cwd: "C:\\project",
  sessionFile: "C:\\one.jsonl",
  persistence: "persisted",
  draft: "first draft",
};
const two: ConversationSelection = { ...one, sessionFile: "C:\\two.jsonl", draft: "second draft" };
function session(selection: ConversationSelection): NonNullable<ConversationState["session"]> {
  return {
    sessionId: selection.sessionFile,
    cwd: selection.cwd,
    sessionFile: selection.sessionFile,
    status: "ready",
    idle: true,
    inputs: [],
    diagnostics: [],
    entries: [],
  };
}
const registerSwitchDraft = () => () => {};
const isSwitchPaused = () => false;

it("guards an unopened target without pausing another session", () => {
  const control = pauseDeletionDraft(one.sessionFile);
  expect(isDeletionDraftPaused(one.sessionFile)).toBe(true);
  expect(isDeletionDraftPaused(two.sessionFile)).toBe(false);
  expect(() => pauseDeletionDraft(one.sessionFile)).toThrow(/already in progress/i);
  control.release();
  control.release();
  expect(isDeletionDraftPaused(one.sessionFile)).toBe(false);
});

it("clears the matching editor only after its captured saved draft is removed", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container, [one, two]);
  try {
    await act(async () =>
      root.render(
        <ConversationDraft
          selection={one}
          active
          editable
          session={session(one)}
          connected
          sendKey="enter"
          switching={false}
          registerSwitchDraft={registerSwitchDraft}
          isSwitchPaused={isSwitchPaused}
        />,
      ),
    );
    const editor = container.querySelector<HTMLTextAreaElement>("#conversation-draft");
    if (!editor) throw new Error("Missing editor");
    const captured = root.store.captureOwn("frontend", one);
    let control!: ReturnType<typeof pauseDeletionDraft>;
    await act(async () => {
      control = pauseDeletionDraft(one.sessionFile);
      expect((await control.settle())?.text).toBe(one.draft);
    });
    await act(async () => control.discardSaved(() => root.store.removeCaptured(captured)));
    expect(editor.value).toBe("");
    expect(root.store.load(one.sessionFile)).toBeNull();
    expect(root.store.load(two.sessionFile)?.draft).toBe(two.draft);
    await act(async () => control.release());
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("deletes an open saved draft without removing attachments or another draft", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container, [one, two]);
  vi.mocked(chooseAttachments).mockResolvedValueOnce([
    { path: "C:\\project\\one.txt", size: 10, sizeError: null },
  ]);
  try {
    await act(async () =>
      root.render(
        <>
          <button type="button" id="notifications-trigger">
            Notifications
          </button>
          <LocalDraftRecovery />
          <ConversationDraft
            selection={one}
            active
            editable
            session={session(one)}
            connected
            sendKey="enter"
            switching={false}
            registerSwitchDraft={registerSwitchDraft}
            isSwitchPaused={isSwitchPaused}
          />
        </>,
      ),
    );
    const buttons = () => [...container.querySelectorAll("button")];
    const attach = buttons().find((button) => button.textContent === "Attach files");
    if (!attach) throw new Error("Missing attachment picker");
    await act(async () => attach.click());
    const review = buttons().find((button) => button.textContent === "Review saved local drafts");
    if (!review) throw new Error("Missing draft review");
    await act(async () => review.click());
    const remove = buttons().find((button) =>
      button.getAttribute("aria-label")?.startsWith("Delete saved draft 1 "),
    );
    if (!remove) throw new Error("Missing draft deletion");
    await act(async () => remove.click());
    const confirm = [...document.querySelectorAll("button")].find(
      (button) => button.textContent === "Delete draft",
    );
    if (!confirm) throw new Error("Missing delete confirmation");
    await act(async () => confirm.click());
    expect(container.querySelector<HTMLTextAreaElement>("#conversation-draft")?.value).toBe("");
    expect(container.textContent).toContain("one.txt");
    expect(root.store.load(one.sessionFile)).toBeNull();
    expect(root.store.load(two.sessionFile)?.draft).toBe(two.draft);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.resetAllMocks();
  }
});

it("preserves the editor when a captured draft changes and is restored during deletion", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container, [one]);
  try {
    await act(async () =>
      root.render(
        <ConversationDraft
          selection={one}
          active
          editable
          session={session(one)}
          connected
          sendKey="enter"
          switching={false}
          registerSwitchDraft={registerSwitchDraft}
          isSwitchPaused={isSwitchPaused}
        />,
      ),
    );
    const captured = root.store.captureOwn("frontend", one);
    let control!: ReturnType<typeof pauseDeletionDraft>;
    await act(async () => {
      control = pauseDeletionDraft(one.sessionFile);
      await control.settle();
      root.store.save({ ...one, draft: "changed" });
      root.store.save(one);
    });
    expect(() => control.discardSaved(() => root.store.removeCaptured(captured))).toThrow(
      /changed/i,
    );
    expect(container.querySelector<HTMLTextAreaElement>("#conversation-draft")?.value).toBe(
      one.draft,
    );
    expect(root.store.load(one.sessionFile)?.draft).toBe(one.draft);
    await act(async () => control.release());
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("settles only the target draft and keeps its pending attachment on cancellation", async () => {
  type Picked = Array<{
    path: string;
    size: number | null;
    sizeError: string | null;
  }> | null;
  let resolvePicker!: (value: Picked) => void;
  const picker = new Promise<Picked>((resolve) => {
    resolvePicker = resolve;
  });
  vi.mocked(chooseAttachments).mockReturnValueOnce(picker);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container, [one, two]);
  const render = (activeFile: string) => (
    <>
      {[one, two].map((selection) => (
        <ConversationDraft
          key={selection.sessionFile}
          selection={selection}
          active={selection.sessionFile === activeFile}
          editable={selection.sessionFile === activeFile}
          session={selection.sessionFile === activeFile ? session(selection) : null}
          connected
          sendKey="enter"
          switching={false}
          registerSwitchDraft={registerSwitchDraft}
          isSwitchPaused={isSwitchPaused}
        />
      ))}
    </>
  );
  try {
    await act(async () => root.render(render(one.sessionFile)));
    const pick = [...container.querySelectorAll("button")].find(
      (item) => item.textContent === "Attach files",
    );
    if (!pick) throw new Error("Missing attachment picker");
    await act(async () => pick.click());
    await act(async () => root.render(render(two.sessionFile)));
    let handle: ReturnType<typeof pauseDeletionDraft> | undefined;
    await act(async () => {
      handle = pauseDeletionDraft(one.sessionFile);
    });
    const control = handle;
    if (!control) throw new Error("Missing target draft");
    expect(container.querySelector("textarea")?.readOnly).toBe(false);
    let settled = false;
    const pending = control.settle().then((result) => {
      settled = true;
      return result;
    });
    await act(async () => {});
    expect(settled).toBe(false);
    await act(async () => {
      resolvePicker([{ path: "C:\\project\\one.txt", size: 10, sizeError: null }]);
      await pending;
    });
    expect(await pending).toEqual({ text: "first draft", attachments: ["one.txt"] });
    await act(async () => control.release());
    await act(async () => root.render(render(one.sessionFile)));
    expect(container.textContent).toContain("one.txt");
    expect(container.querySelector("textarea")?.value).toBe("first draft");
    expect(container.querySelector("textarea")?.readOnly).toBe(false);
  } finally {
    resolvePicker(null);
    await act(async () => root.unmount());
    container.remove();
    vi.resetAllMocks();
  }
});

it("does not settle a draft after an uncertain send", async () => {
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  let rejectSend!: (error: Error) => void;
  vi.mocked(sendConversation).mockReturnValueOnce(
    new Promise((_, reject) => {
      rejectSend = reject;
    }),
  );
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container, [one]);
  try {
    await act(async () =>
      root.render(
        <ConversationDraft
          selection={one}
          active
          editable
          session={session(one)}
          connected
          sendKey="enter"
          switching={false}
          registerSwitchDraft={registerSwitchDraft}
          isSwitchPaused={isSwitchPaused}
        />,
      ),
    );
    const send = [...container.querySelectorAll("button")].find(
      (item) => item.textContent === "Send",
    );
    if (!send) throw new Error("Missing send button");
    await act(async () => send.click());
    let handle: ReturnType<typeof pauseDeletionDraft> | undefined;
    await act(async () => {
      handle = pauseDeletionDraft(one.sessionFile);
    });

    const control = handle;
    if (!control) throw new Error("Missing target draft");
    const settled = expect(control.settle()).rejects.toThrow(/send needs review/i);
    await act(async () => {
      rejectSend(new Error("Connection lost"));
      await settled;
    });
    await act(async () => control.release());
    expect(container.querySelector("textarea")?.value).toBe("first draft");
    vi.mocked(sendConversation).mockResolvedValueOnce();
    await act(async () => send.click());
    const editor = container.querySelector("textarea");
    const descriptor = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value");
    if (!editor || !descriptor?.set) throw new Error("Missing draft editor");
    await act(async () => {
      descriptor.set?.call(editor, "new draft");
      editor.dispatchEvent(new Event("input", { bubbles: true }));
    });
    vi.mocked(chooseAttachments).mockResolvedValueOnce([
      { path: "C:\\project\\new.txt", size: 10, sizeError: null },
    ]);
    const attach = [...container.querySelectorAll("button")].find(
      (item) => item.textContent === "Attach files",
    );
    if (!attach) throw new Error("Missing attachment picker");
    await act(async () => attach.click());
    let retry: ReturnType<typeof pauseDeletionDraft> | undefined;
    await act(async () => {
      retry = pauseDeletionDraft(one.sessionFile);
    });
    if (!retry) throw new Error("Missing target draft");
    const retryControl = retry;
    await expect(retryControl.settle()).rejects.toThrow(/send needs review/i);
    await act(async () => retryControl.release());
    const reviewed = [...container.querySelectorAll("button")].find(
      (item) => item.textContent === "I reviewed the conversation",
    );
    if (!reviewed) throw new Error("Missing uncertain-send acknowledgement");
    await act(async () => reviewed.click());
    expect(document.activeElement).toBe(editor);
    let final: ReturnType<typeof pauseDeletionDraft> | undefined;
    await act(async () => {
      final = pauseDeletionDraft(one.sessionFile);
    });
    if (!final) throw new Error("Missing target draft");
    const finalControl = final;
    expect(await finalControl.settle()).toEqual({ text: "new draft", attachments: ["new.txt"] });
    await act(async () => finalControl.release());
  } finally {
    await act(async () => root.unmount());
    container.remove();
    focus.mockRestore();
    vi.resetAllMocks();
  }
});

it("marks an already-reported draft save failure during deletion settlement", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container, [one]);
  vi.spyOn(root.storage, "setItem").mockImplementation(() => {
    throw new Error("Save failed");
  });
  try {
    await act(async () =>
      root.render(
        <ConversationDraft
          selection={one}
          active
          editable
          session={session(one)}
          connected
          sendKey="enter"
          switching={false}
          registerSwitchDraft={registerSwitchDraft}
          isSwitchPaused={isSwitchPaused}
        />,
      ),
    );
    const editor = container.querySelector("textarea");
    const descriptor = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value");
    if (!editor || !descriptor?.set) throw new Error("Missing draft editor");
    await act(async () => {
      descriptor.set?.call(editor, "Changed draft");
      editor.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(toastForeground).toHaveBeenCalledWith("Draft not saved: Save failed", "error");
    let control: ReturnType<typeof pauseDeletionDraft> | undefined;
    await act(async () => {
      control = pauseDeletionDraft(one.sessionFile);
    });
    const handle = control;
    if (!handle) throw new Error("Missing target draft");
    try {
      await expect(handle.settle()).rejects.toBeInstanceOf(DeletionDraftSaveFailure);
      expect(editor.value).toBe("Changed draft");
    } finally {
      await act(async () => handle.release());
    }
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.resetAllMocks();
  }
});
