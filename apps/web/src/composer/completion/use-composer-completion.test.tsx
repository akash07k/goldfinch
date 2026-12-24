// @vitest-environment happy-dom
import { act, useRef } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { loadCompletion } from "./composer-completion-source";
import { announceForeground } from "../../feedback/foreground-announcement";
import { toastForeground } from "../../feedback/foreground-toast";
import { useComposerCompletion } from "./use-composer-completion";

vi.mock("./composer-completion-source", () => ({ loadCompletion: vi.fn(), rankCommands: vi.fn() }));
vi.mock("../../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
vi.mock("../../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function Fixture({ onEnter }: { onEnter?: (handled: boolean) => void }) {
  const editor = useRef<HTMLTextAreaElement>(null);
  const completion = useComposerCompletion({
    editor,
    sessionId: "session",
    enabled: true,
    replace: () => {},
  });
  return (
    <>
      <textarea
        ref={editor}
        onInput={completion.refresh}
        onKeyDown={(event) => {
          if (event.key === "Enter") onEnter?.(completion.accept());
        }}
      />
      {completion.error && <p>Cannot load suggestions: {completion.error}</p>}
      {completion.warning && <p>{completion.warning}</p>}
      {completion.items.map((item) => (
        <span key={item.value}>{item.label}</span>
      ))}
    </>
  );
}

afterEach(() => vi.resetAllMocks());

it.each([
  { text: "@rea", handled: true },
  { text: "ordinary text", handled: false },
])("keeps Enter while the first path suggestions load, text=$text", async ({ text, handled }) => {
  vi.mocked(loadCompletion).mockReturnValue(new Promise(() => {}));
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const onEnter = vi.fn();
  try {
    await act(async () => root.render(<Fixture onEnter={onEnter} />));
    const editor = container.querySelector("textarea")!;
    await act(async () => {
      editor.focus();
      editor.value = text;
      editor.setSelectionRange(text.length, text.length);
      editor.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () =>
      editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
    );
    expect(onEnter).toHaveBeenCalledExactlyOnceWith(handled);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it.each([true, false])("only reports a current completion failure, current=%s", async (current) => {
  let reject!: (error: Error) => void;
  vi.mocked(loadCompletion).mockReturnValue(new Promise((_, fail) => (reject = fail)));
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Fixture />));
    const editor = container.querySelector("textarea");
    if (!editor) throw new Error("Missing editor");
    await act(async () => {
      editor.focus();
      editor.value = "/command";
      editor.setSelectionRange(editor.value.length, editor.value.length);
      editor.dispatchEvent(new Event("input", { bubbles: true }));
    });

    if (!current) {
      await act(async () => {
        editor.value = "ordinary text";
        editor.setSelectionRange(editor.value.length, editor.value.length);
        editor.dispatchEvent(new Event("input", { bubbles: true }));
      });
    }
    await act(async () => reject(new Error("Cannot load commands")));
    if (current) {
      expect(container.textContent).toContain("Cannot load suggestions: Cannot load commands");
      expect(toastForeground).toHaveBeenCalledExactlyOnceWith(
        "Cannot load suggestions: Cannot load commands",
        "error",
      );
    } else {
      expect(container.textContent).not.toContain("Cannot load commands");
      expect(toastForeground).not.toHaveBeenCalled();
    }
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it.each([true, false])(
  "keeps partial path results and reports only current warnings, current=%s",
  async (current) => {
    let finish!: (value: Awaited<ReturnType<typeof loadCompletion>>) => void;
    vi.mocked(loadCompletion).mockReturnValue(new Promise((resolve) => (finish = resolve)));
    vi.mocked(toastForeground).mockReturnValue(true);
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () => root.render(<Fixture />));
      const editor = container.querySelector("textarea")!;
      await act(async () => {
        editor.focus();
        editor.value = "@match";
        editor.setSelectionRange(editor.value.length, editor.value.length);
        editor.dispatchEvent(new Event("input", { bubbles: true }));
      });
      if (!current) {
        await act(async () => {
          editor.value = "ordinary text";
          editor.setSelectionRange(editor.value.length, editor.value.length);
          editor.dispatchEvent(new Event("input", { bubbles: true }));
        });
      }
      await act(async () =>
        finish({
          items: [{ value: "match-good.txt", label: "match-good.txt" }],
          warnings: ["Cannot inspect match-broken"],
        }),
      );

      if (current) {
        expect(container.textContent).toContain("match-good.txt");
        expect(container.textContent).toContain("Cannot inspect match-broken");
        await act(async () => {
          editor.value = "@mat";
          editor.setSelectionRange(editor.value.length, editor.value.length);
          editor.dispatchEvent(new Event("input", { bubbles: true }));
        });
        expect(toastForeground).toHaveBeenCalledExactlyOnceWith(
          "Some path suggestions could not be inspected: Cannot inspect match-broken",
          "warning",
        );
        await act(async () => {
          editor.value = "ordinary text";
          editor.setSelectionRange(editor.value.length, editor.value.length);
          editor.dispatchEvent(new Event("input", { bubbles: true }));
          editor.value = "@match";
          editor.setSelectionRange(editor.value.length, editor.value.length);
          editor.dispatchEvent(new Event("input", { bubbles: true }));
        });
        expect(toastForeground).toHaveBeenCalledTimes(2);
      } else {
        expect(container.textContent).not.toContain("match-good.txt");
        expect(container.textContent).not.toContain("match-broken");
        expect(toastForeground).not.toHaveBeenCalled();
      }
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  },
);

it("announces no suggestions after typing past the list before the lookup answers", async () => {
  let finish!: (value: Awaited<ReturnType<typeof loadCompletion>>) => void;
  vi.mocked(loadCompletion)
    .mockResolvedValueOnce({ items: [{ value: "good.txt", label: "good.txt" }] })
    .mockReturnValue(new Promise((resolve) => (finish = resolve)));
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Fixture />));
    const editor = container.querySelector("textarea")!;
    for (const value of ["@good", "@goodx", "@goodxy"])
      await act(async () => {
        editor.focus();
        editor.value = value;
        editor.setSelectionRange(value.length, value.length);
        editor.dispatchEvent(new Event("input", { bubbles: true }));
      });
    await act(async () => finish({ items: [] }));
    expect(announceForeground).toHaveBeenCalledExactlyOnceWith("No suggestions.");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("presents a still-current path warning when the window regains focus", async () => {
  vi.mocked(loadCompletion).mockResolvedValue({
    items: [{ value: "good.txt", label: "good.txt" }],
    warnings: ["Cannot inspect broken"],
  });
  vi.mocked(toastForeground).mockReturnValueOnce(false).mockReturnValue(true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Fixture />));
    const editor = container.querySelector("textarea")!;
    await act(async () => {
      editor.focus();
      editor.value = "@match";
      editor.setSelectionRange(editor.value.length, editor.value.length);
      editor.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(container.textContent).toContain("Cannot inspect broken");
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      window.dispatchEvent(new Event("focus"));
    });
    expect(toastForeground).toHaveBeenCalledTimes(2);
    expect(toastForeground).toHaveBeenLastCalledWith(
      "Some path suggestions could not be inspected: Cannot inspect broken",
      "warning",
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
