import { act } from "react";
import type { Root } from "react-dom/client";
import type { ComposerSendKey, ConversationSelection, ConversationState } from "contracts";
import { ConversationDraft } from "./conversation-draft";
import { frontendDraftsContext } from "./draft/frontend-drafts";
import type { createLocalDrafts } from "./draft/local-drafts";

export async function renderComposer(
  root: Root,
  container: HTMLDivElement,
  drafts: ReturnType<typeof createLocalDrafts>,
  selection: ConversationSelection,
  session: ConversationState["session"],
  sendKey: ComposerSendKey,
) {
  await act(async () =>
    root.render(
      <frontendDraftsContext.Provider value={{ store: drafts, restorable: true }}>
        <ConversationDraft
          selection={selection}
          active
          editable
          session={session}
          connected
          sendKey={sendKey}
          switching={false}
          registerSwitchDraft={() => () => {}}
          isSwitchPaused={() => false}
        />
      </frontendDraftsContext.Provider>,
    ),
  );
  const editor = container.querySelector("textarea");
  if (!editor) throw new Error("Missing composer");
  return editor;
}

export async function input(editor: HTMLTextAreaElement, value: string, caret = value.length) {
  await act(async () => {
    editor.focus();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
      editor,
      value,
    );
    editor.setSelectionRange(caret, caret);
    editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" }));
  });
}

export async function key(
  editor: HTMLTextAreaElement,
  key: string,
  options: KeyboardEventInit = {},
) {
  await act(async () =>
    editor.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, ...options })),
  );
}
