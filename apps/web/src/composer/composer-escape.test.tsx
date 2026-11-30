// @vitest-environment happy-dom
import { act, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { ComposerAutocomplete } from "./completion/composer-autocomplete";
import { useComposerCompletion } from "./completion/use-composer-completion";

vi.mock("../conversation/conversation", () => ({
  loadSessionCommands: vi.fn().mockResolvedValue({
    sessionId: "session",
    commands: [{ name: "fixture", source: "extension" }],
  }),
  loadSessionPaths: vi.fn(),
  loadCommandArguments: vi.fn(),
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("keeps suggestions and the draft on modified or composing Escape", async () => {
  function Example() {
    const editor = useRef<HTMLTextAreaElement>(null);
    const [text, setText] = useState("/fi");
    const completion = useComposerCompletion({
      editor,
      sessionId: "session",
      enabled: true,
      replace: setText,
    });
    return (
      <ComposerAutocomplete
        editor={editor}
        text={text}
        readOnly={false}
        sendKey="enter"
        completion={completion}
        onChange={(event) => setText(event.currentTarget.value)}
        onSelectionChange={() => {}}
        onPaste={() => {}}
        onSend={() => {}}
      />
    );
  }
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Example />));
    const editor = container.querySelector("textarea");
    if (!editor) throw new Error("Missing composer");
    await act(async () => {
      editor.setSelectionRange(3, 3);
      editor.focus();
    });
    await vi.waitFor(() => expect(editor.getAttribute("aria-expanded")).toBe("true"));
    for (const options of [
      { ctrlKey: true },
      { altKey: true },
      { metaKey: true },
      { shiftKey: true },
      { isComposing: true },
      { keyCode: 229 },
    ]) {
      const event = new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
        ...options,
      });
      await act(async () => editor.dispatchEvent(event));
      expect(event.defaultPrevented).toBe(false);
      expect(editor.getAttribute("aria-expanded")).toBe("true");
      expect(editor.value).toBe("/fi");
    }
    await act(async () =>
      editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
    );
    expect(editor.getAttribute("aria-expanded")).not.toBe("true");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  }
});
