// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { announceForeground } from "../feedback/foreground-announcement";
import { toastForeground } from "../feedback/foreground-toast";
import { Transcript } from "./transcript";
import { SessionTranscript } from "./session-transcript";
import { createSessionReferences } from "../sessions/session-references";
import { SessionReferencesProvider } from "../sessions/session-references-provider";
import type { TranscriptMessage } from "./data/transcript-messages";

vi.mock("../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
vi.mock("../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function copy(target: HTMLElement) {
  target.dispatchEvent(
    new KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      altKey: true,
      shiftKey: true,
      key: "C",
      code: "KeyC",
    }),
  );
}

it("copies only the latest message's original text and reports missing text or clipboard errors", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const message: TranscriptMessage = {
    id: "assistant",
    role: "assistant",
    parts: [
      { id: "text1", type: "text", text: "# Original\n", streaming: false },
      { id: "reason", type: "thinking", text: "private reasoning", streaming: false },
      { id: "text2", type: "text", text: "**Markdown**", streaming: false },
    ],
  };
  try {
    await act(async () => root.render(<Transcript messages={[message]} />));
    await act(async () => copy(container));
    expect(writeText).toHaveBeenCalledOnce();
    expect(writeText).toHaveBeenCalledWith("# Original\n\n\n**Markdown**");
    expect(announceForeground).toHaveBeenLastCalledWith("Message text copied.");
    await act(async () =>
      root.render(<Transcript messages={[{ ...message, parts: [message.parts[1]!] }]} />),
    );
    await act(async () => copy(container));
    expect(writeText).toHaveBeenCalledOnce();
    expect(announceForeground).toHaveBeenLastCalledWith("The latest message has no text to copy.");
    await act(async () => root.render(<Transcript messages={[message]} />));
    writeText.mockRejectedValueOnce(new Error("Clipboard unavailable"));
    await act(async () => copy(container));
    expect(toastForeground).toHaveBeenLastCalledWith(
      "Cannot copy message text: Clipboard unavailable",
      "error",
    );
    expect(announceForeground).not.toHaveBeenCalledWith(expect.stringContaining("Cannot copy"));
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  }
});

it("does not announce an old clipboard result after changing sessions", async () => {
  let finish!: () => void;
  const writeText = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const message: TranscriptMessage = {
    id: "message",
    role: "user",
    parts: [{ id: "text", type: "text", text: "Original", streaming: false }],
  };
  try {
    await act(async () => root.render(<Transcript key="one" messages={[message]} />));
    await act(async () => copy(container));
    await act(async () => root.render(<Transcript key="two" messages={[]} />));
    await act(async () => finish());
    expect(writeText).toHaveBeenCalledWith("Original");
    expect(announceForeground).not.toHaveBeenCalledWith("Message text copied.");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  }
});

it("reports a clipboard failure even after the transcript changes", async () => {
  let reject!: (error: Error) => void;
  const writeText = vi.fn(() => new Promise<void>((_, fail) => (reject = fail)));
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const message: TranscriptMessage = {
    id: "message",
    role: "user",
    parts: [{ id: "text", type: "text", text: "Original", streaming: false }],
  };
  try {
    await act(async () => root.render(<Transcript key="one" messages={[message]} />));
    await act(async () => copy(container));
    await act(async () => root.render(<Transcript key="two" messages={[]} />));
    await act(async () => reject(new Error("Clipboard unavailable")));
    expect(toastForeground).toHaveBeenCalledWith(
      "Cannot copy message text: Clipboard unavailable",
      "error",
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  }
});

it.each(["shortcut", "button"] as const)(
  "retains a switched session's %s clipboard failure until focus returns",
  async (action) => {
    let reject!: (error: Error) => void;
    const writeText = vi.fn(() => new Promise<void>((_, fail) => (reject = fail)));
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    vi.mocked(toastForeground).mockReturnValueOnce(false).mockReturnValueOnce(true);
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const message: TranscriptMessage = {
      id: "message",
      role: "user",
      parts: [{ id: "text", type: "text", text: "Original", streaming: false }],
    };
    const session = {
      sessionId: "one",
      name: "Original",
      cwd: "C:\\project",
      sessionFile: "C:\\session.jsonl",
      status: "ready" as const,
      idle: true,
      waiting: false,
      inputs: [],
      diagnostics: [],
      entries: [],
    };
    const references = createSessionReferences();
    function render(active: typeof session, background: (typeof session)[] = []) {
      references.setConversation({ type: "conversation-state", session: active, background });
      root.render(
        <SessionReferencesProvider references={references}>
          <SessionTranscript
            session={active}
            messages={active.sessionId === "one" ? [message] : []}
            questionPresentation="modal"
            inlineQuestionsRef={() => {}}
          />
        </SessionReferencesProvider>,
      );
    }
    try {
      await act(async () => render(session));
      if (action === "shortcut") await act(async () => copy(container));
      else {
        const copyButton = container.querySelector<HTMLButtonElement>(
          '[aria-label="Copy user message 1"]',
        );
        if (!copyButton) throw new Error("Missing copy button");
        await act(async () => copyButton.click());
      }
      await act(async () => render({ ...session, sessionId: "two" }, [session]));
      await act(async () => reject(new Error("Clipboard unavailable")));
      await act(async () =>
        render({ ...session, sessionId: "two" }, [{ ...session, name: "Renamed" }]),
      );
      await act(async () => window.dispatchEvent(new Event("focus")));
      expect(toastForeground).toHaveBeenLastCalledWith(
        `Cannot copy message${action === "shortcut" ? " text" : ""}: Clipboard unavailable Session: Renamed`,
        "error",
      );
      await act(async () => document.dispatchEvent(new Event("visibilitychange")));
      expect(toastForeground).toHaveBeenCalledTimes(2);
    } finally {
      await act(async () => root.unmount());
      container.remove();
      vi.unstubAllGlobals();
      vi.clearAllMocks();
    }
  },
);
