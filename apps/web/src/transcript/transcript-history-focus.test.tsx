// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { ConversationState } from "contracts";
import { expect, it, vi } from "vite-plus/test";
import { SessionTranscript } from "./session-transcript";
import type { TranscriptMessage } from "./data/transcript-messages";

vi.mock("../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function message(id: string): TranscriptMessage {
  return {
    id,
    role: "user",
    parts: [{ id: `${id}:0`, type: "text", text: id, streaming: false }],
  };
}

function session(anchor = "c"): NonNullable<ConversationState["session"]> {
  return {
    sessionId: "session",
    cwd: "project",
    status: "ready",
    idle: true,
    inputs: [],
    diagnostics: [],
    entries: [],
    transcriptWindow: { anchor, before: "a", limit: 2 },
  };
}

function render(current: NonNullable<ConversationState["session"]>, messages: TranscriptMessage[]) {
  return (
    <SessionTranscript
      session={current}
      messages={messages}
      questionPresentation="modal"
      inlineQuestionsRef={null}
    />
  );
}

it("keeps transcript focus when another client switches or clears history", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const old = {
    ...session(),
    transcriptWindow: { ...session().transcriptWindow!, revision: "old" },
  };
  const changed = {
    ...session("new"),
    transcriptWindow: { anchor: "new", limit: 2, revision: "new" },
  };
  const cleared = { ...session(), transcriptWindow: { limit: 2, revision: "cleared" } };
  try {
    await act(async () => root.render(render(old, [message("b"), message("c")])));
    const heading = container.querySelector<HTMLElement>('[data-message-heading="b"]');
    if (!heading) throw new Error("Missing message heading");
    heading.focus();
    await act(async () => root.render(render(changed, [message("new")])));
    expect(container.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(document.body);
    await act(async () => root.render(render(cleared, [])));
    expect(container.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(document.body);
  } finally {
    hasFocus.mockRestore();
    await act(async () => root.unmount());
    container.remove();
  }
});

it("does not steal focus outside the transcript when history changes", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  const other = document.body.appendChild(document.createElement("button"));
  const root = createRoot(container);
  const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const old = {
    ...session(),
    transcriptWindow: { ...session().transcriptWindow!, revision: "old" },
  };
  const changed = {
    ...session("new"),
    transcriptWindow: { anchor: "new", limit: 2, revision: "new" },
  };
  try {
    await act(async () => root.render(render(old, [message("b"), message("c")])));
    other.focus();
    await act(async () => root.render(render(changed, [message("new")])));
    expect(document.activeElement).toBe(other);
  } finally {
    hasFocus.mockRestore();
    await act(async () => root.unmount());
    container.remove();
    other.remove();
  }
});
