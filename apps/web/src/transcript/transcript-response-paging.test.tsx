// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { ConversationState } from "contracts";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { SessionTranscript } from "./session-transcript";
import { transcriptMessages, type TranscriptMessage } from "./data/transcript-messages";
import { announceForeground } from "../feedback/foreground-announcement";

const load = vi.hoisted(() => vi.fn());
vi.mock("../conversation/conversation", async (original) => ({
  ...(await original<typeof import("../conversation/conversation")>()),
  loadTranscriptPage: load,
}));
vi.mock("../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
afterEach(() => vi.resetAllMocks());

function response(id: string) {
  return {
    id,
    entry: {
      type: "message",
      message: { role: "assistant", content: [{ type: "text", text: id }] },
    },
  };
}
function previousResponse() {
  document.activeElement?.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "[",
      code: "BracketLeft",
      altKey: true,
      bubbles: true,
    }),
  );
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

it("navigates responses on a page and across an older page boundary", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const current = transcriptMessages({
    sessionId: "session",
    entries: [response("b"), response("c")],
  });
  load
    .mockResolvedValueOnce({ anchor: "c", entries: [response("a")] })
    .mockResolvedValueOnce({ anchor: "c", before: "a", entries: [response("b"), response("c")] });
  const press = (direction: "older" | "newer") =>
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: direction === "older" ? "[" : "]",
        code: direction === "older" ? "BracketLeft" : "BracketRight",
        altKey: true,
        bubbles: true,
      }),
    );
  try {
    await act(async () => root.render(render(session(), current)));
    const last = container.querySelector<HTMLElement>('[data-segment-heading="c:response:1"]')!;
    last.focus();
    await act(async () => press("older"));
    await vi.waitFor(() =>
      expect((document.activeElement as HTMLElement).dataset.segmentHeading).toBe("b:response:1"),
    );
    await act(async () => press("older"));
    await vi.waitFor(() =>
      expect((document.activeElement as HTMLElement).dataset.segmentHeading).toBe("a:response:1"),
    );
    expect(load).toHaveBeenCalledWith({ sessionId: "session", anchor: "c", end: "a", limit: 2 });
    await act(async () => press("newer"));
    await vi.waitFor(() =>
      expect((document.activeElement as HTMLElement).dataset.segmentHeading).toBe("b:response:1"),
    );
    await act(async () =>
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "a", altKey: true, bubbles: true }),
      ),
    );
    await vi.waitFor(() =>
      expect((document.activeElement as HTMLElement).dataset.segmentHeading).toBe("c:response:1"),
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("keeps a navigation target on an empty page and continues to an older response", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const current = transcriptMessages({ sessionId: "session", entries: [response("c")] });
  load
    .mockResolvedValueOnce({ anchor: "c", before: "z", entries: [] })
    .mockResolvedValueOnce({ anchor: "c", entries: [response("z")] });
  try {
    await act(async () => root.render(render(session(), current)));
    container.querySelector<HTMLElement>('[data-segment-heading="c:response:1"]')!.focus();
    await act(async () => previousResponse());
    await vi.waitFor(() =>
      expect(document.activeElement?.getAttribute("aria-label")).toBe("Conversation transcript"),
    );
    expect(announceForeground).toHaveBeenCalledWith("No responses on this page.");
    await act(async () => previousResponse());
    await vi.waitFor(() =>
      expect((document.activeElement as HTMLElement).dataset.segmentHeading).toBe("z:response:1"),
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("does not steal focus when response page loading finishes after focus moves", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  const other = document.body.appendChild(document.createElement("button"));
  const root = createRoot(container);
  const current = transcriptMessages({ sessionId: "session", entries: [response("c")] });
  let resolve!: (value: { anchor: string; entries: ReturnType<typeof response>[] }) => void;
  load.mockReturnValueOnce(new Promise((done) => (resolve = done)));
  try {
    await act(async () => root.render(render(session(), current)));
    container.querySelector<HTMLElement>('[data-segment-heading="c:response:1"]')!.focus();
    await act(async () => previousResponse());
    other.focus();
    await act(async () => resolve({ anchor: "c", entries: [response("a")] }));
    expect(document.activeElement).toBe(other);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    other.remove();
  }
});

it("keeps the current response focused when loading the previous page fails", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const current = transcriptMessages({ sessionId: "session", entries: [response("c")] });
  load.mockRejectedValueOnce(new Error("Page unavailable"));
  try {
    await act(async () => root.render(render(session(), current)));
    const heading = container.querySelector<HTMLElement>('[data-segment-heading="c:response:1"]')!;
    heading.focus();
    await act(async () => previousResponse());
    expect(document.activeElement).toBe(heading);
    expect(announceForeground).toHaveBeenCalledWith(
      "Cannot load transcript page: Page unavailable",
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
