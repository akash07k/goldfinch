// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { ConversationState } from "contracts";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { SessionTranscript } from "./session-transcript";
import {
  keepUnchanged,
  transcriptMessages,
  type TranscriptMessage,
} from "./data/transcript-messages";
import { announceForeground } from "../feedback/foreground-announcement";

const load = vi.hoisted(() => vi.fn());
vi.mock("../conversation/conversation", async (original) => ({
  ...(await original<typeof import("../conversation/conversation")>()),
  loadTranscriptPage: load,
}));
vi.mock("../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
afterEach(() => vi.resetAllMocks());

function message(id: string): TranscriptMessage {
  return {
    id,
    role: "user",
    parts: [{ id: `${id}:0`, type: "text", text: id, streaming: false }],
  };
}
function entry(id: string) {
  return { id, entry: { type: "message", message: { role: "user", content: id } } };
}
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
function button(container: HTMLElement, label: string) {
  const found = [...container.querySelectorAll("button")].find(
    (item) => item.textContent === label,
  );
  if (!found) throw new Error(`Missing ${label}`);
  return found;
}
function shown(container: HTMLElement) {
  return [...container.querySelectorAll<HTMLElement>("[data-message-id]")].map(
    (item) => item.dataset.messageId,
  );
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

it("keeps an older page stable during live updates and returns through newer pages", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  load
    .mockResolvedValueOnce({ anchor: "c", entries: [entry("a")] })
    .mockResolvedValueOnce({ anchor: "c", before: "a", entries: [entry("b"), entry("c")] });
  try {
    await act(async () => root.render(render(session(), [message("b"), message("c")])));
    const older = button(container, "Older messages");
    older.focus();
    await act(async () => older.click());
    expect(load).toHaveBeenCalledWith({ sessionId: "session", anchor: "c", end: "a", limit: 2 });
    expect(shown(container)).toEqual(["a"]);
    expect(document.activeElement).toBe(older);
    await act(async () => root.render(render(session("d"), [message("c"), message("d")])));
    expect(shown(container)).toEqual(["a"]);
    await act(async () => button(container, "Newer messages").click());
    expect(shown(container)).toEqual(["b", "c"]);
    await act(async () => button(container, "Latest messages (updated)").click());
    expect(shown(container)).toEqual(["c", "d"]);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("marks updated latest messages while viewing history and clears the marker on return", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const original = [message("b"), message("c")];
  load
    .mockResolvedValueOnce({ anchor: "c", entries: [entry("a")] })
    .mockResolvedValueOnce({ anchor: "c", entries: [entry("a")] });
  try {
    await act(async () => root.render(render(session(), original)));
    await act(async () => button(container, "Older messages").click());
    await act(async () =>
      root.render(render(session(), keepUnchanged(original, [message("b"), message("c")]))),
    );
    expect(container.textContent).not.toContain("Latest messages have changed.");
    const updated = [original[0]!, { ...original[1]!, parts: [message("changed").parts[0]!] }];
    await act(async () => root.render(render(session(), updated)));
    expect(shown(container)).toEqual(["a"]);
    expect(container.textContent).toContain("Latest messages have changed.");
    await act(async () => button(container, "Latest messages (updated)").click());
    expect(container.textContent).not.toContain("Latest messages have changed.");
    await act(async () => button(container, "Older messages").click());
    expect(container.textContent).not.toContain("Latest messages have changed.");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("marks updates that arrive while an older page is loading", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const original = [message("b"), message("c")];
  let resolve!: (value: { anchor: string; entries: ReturnType<typeof entry>[] }) => void;
  load.mockReturnValueOnce(new Promise((done) => (resolve = done)));
  try {
    await act(async () => root.render(render(session(), original)));
    await act(async () => button(container, "Older messages").click());
    await act(async () => root.render(render(session("d"), [original[1]!, message("d")])));
    await act(async () => resolve({ anchor: "c", entries: [entry("a")] }));
    expect(shown(container)).toEqual(["a"]);
    expect(button(container, "Latest messages (updated)")).toBeTruthy();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("discards a pending update marker if loading the older page fails", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const original = [message("b"), message("c")];
  const updated = [original[1]!, message("d")];
  let reject!: (reason: Error) => void;
  load
    .mockReturnValueOnce(new Promise((_, fail) => (reject = fail)))
    .mockResolvedValueOnce({ anchor: "d", entries: [entry("a")] });
  try {
    await act(async () => root.render(render(session(), original)));
    await act(async () => button(container, "Older messages").click());
    await act(async () => root.render(render(session("d"), updated)));
    await act(async () => reject(new Error("Page unavailable")));
    await act(async () => button(container, "Older messages").click());
    expect(container.textContent).not.toContain("Latest messages have changed.");
    expect(button(container, "Latest messages")).toBeTruthy();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("preserves the current page and reports stale navigation", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  load.mockRejectedValueOnce(new Error("Transcript history changed."));
  try {
    await act(async () => root.render(render(session(), [message("b"), message("c")])));
    await act(async () => button(container, "Older messages").click());
    expect(shown(container)).toEqual(["b", "c"]);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("history changed");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("returns to the latest page when a latest-message shortcut targets it", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  const editor = document.body.appendChild(document.createElement("textarea"));
  editor.id = "conversation-draft";
  const root = createRoot(container);
  load.mockResolvedValueOnce({ anchor: "c", entries: [entry("a")] });
  try {
    await act(async () => root.render(render(session(), [message("b"), message("c")])));
    await act(async () => button(container, "Older messages").click());
    editor.focus();
    await act(async () =>
      editor.dispatchEvent(new KeyboardEvent("keydown", { key: "u", altKey: true, bubbles: true })),
    );
    await vi.waitFor(() =>
      expect((document.activeElement as HTMLElement).dataset.messageHeading).toBe("c"),
    );
    expect(shown(container)).toEqual(["b", "c"]);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    editor.remove();
  }
});

it("previews and opens a recent message beyond the latest page", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  const editor = document.body.appendChild(document.createElement("textarea"));
  editor.id = "conversation-draft";
  const root = createRoot(container);
  const one = { ...session(), transcriptWindow: { anchor: "c", before: "b", limit: 1 } };
  load
    .mockResolvedValueOnce({ anchor: "c", before: "a", entries: [entry("b")] })
    .mockResolvedValueOnce({ anchor: "c", entries: [entry("a")] })
    .mockResolvedValueOnce({ anchor: "c", entries: [entry("a")] });
  const press = () =>
    editor.dispatchEvent(
      new KeyboardEvent("keydown", { key: "3", code: "Digit3", altKey: true, bubbles: true }),
    );
  try {
    await act(async () => root.render(render(one, [message("c")])));
    editor.focus();
    await act(async () => press());
    await vi.waitFor(() => expect(announceForeground).toHaveBeenCalledWith("You. a."));
    expect(shown(container)).toEqual(["c"]);
    await act(async () => press());
    await vi.waitFor(() =>
      expect((document.activeElement as HTMLElement).dataset.messageHeading).toBe("a"),
    );
    expect(shown(container)).toEqual(["a"]);
    expect(load).toHaveBeenLastCalledWith({
      sessionId: "session",
      anchor: "c",
      end: "a",
      limit: 1,
    });
  } finally {
    await act(async () => root.unmount());
    container.remove();
    editor.remove();
  }
});

it("finds the latest user message on an older page", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  const editor = document.body.appendChild(document.createElement("textarea"));
  editor.id = "conversation-draft";
  const root = createRoot(container);
  const one = { ...session(), transcriptWindow: { anchor: "c", before: "b", limit: 1 } };
  const answer: TranscriptMessage = { id: "c", role: "assistant", parts: [] };
  load
    .mockResolvedValueOnce({ anchor: "c", entries: [entry("b")] })
    .mockResolvedValueOnce({ anchor: "c", entries: [entry("b")] });
  try {
    await act(async () => root.render(render(one, [answer])));
    editor.focus();
    await act(async () =>
      editor.dispatchEvent(new KeyboardEvent("keydown", { key: "u", altKey: true, bubbles: true })),
    );
    await vi.waitFor(() =>
      expect((document.activeElement as HTMLElement).dataset.messageHeading).toBe("b"),
    );
    expect(shown(container)).toEqual(["b"]);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    editor.remove();
  }
});

it("honors a double press while the older-message lookup is still pending", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  const editor = document.body.appendChild(document.createElement("textarea"));
  editor.id = "conversation-draft";
  const root = createRoot(container);
  const one = { ...session(), transcriptWindow: { anchor: "c", before: "b", limit: 1 } };
  let resolve!: (value: unknown) => void;
  load
    .mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      }),
    )
    .mockResolvedValueOnce({ anchor: "c", entries: [entry("b")] });
  const press = () =>
    editor.dispatchEvent(
      new KeyboardEvent("keydown", { key: "2", code: "Digit2", altKey: true, bubbles: true }),
    );
  try {
    await act(async () => root.render(render(one, [message("c")])));
    editor.focus();
    await act(async () => {
      press();
      press();
    });
    await act(async () => resolve({ anchor: "c", entries: [entry("b")] }));
    await vi.waitFor(() =>
      expect((document.activeElement as HTMLElement).dataset.messageHeading).toBe("b"),
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
    editor.remove();
  }
});

it("cancels a history shortcut search when focus moves", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  const editor = document.body.appendChild(document.createElement("textarea"));
  const other = document.body.appendChild(document.createElement("button"));
  editor.id = "conversation-draft";
  const root = createRoot(container);
  const one = { ...session(), transcriptWindow: { anchor: "c", before: "b", limit: 1 } };
  let resolve!: (value: unknown) => void;
  load.mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    }),
  );
  try {
    await act(async () => root.render(render(one, [message("c")])));
    editor.focus();
    await act(async () =>
      editor.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "2",
          code: "Digit2",
          altKey: true,
          bubbles: true,
        }),
      ),
    );
    other.focus();
    await act(async () => resolve({ anchor: "c", entries: [entry("b")] }));
    expect(document.activeElement).toBe(other);
    expect(shown(container)).toEqual(["c"]);
    expect(announceForeground).not.toHaveBeenCalledWith("You. b.");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    editor.remove();
    other.remove();
  }
});

it("does not evict the viewed page when newer snapshots arrive", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(render(session(), [message("b"), message("c")])));
    await act(async () => root.render(render(session("d"), [message("c"), message("d")])));
    expect(shown(container)).toEqual(["b", "c"]);
    expect(container.textContent).toContain("Viewing earlier history");
    await act(async () => button(container, "Latest messages (updated)").click());
    expect(shown(container)).toEqual(["c", "d"]);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("visits intervening pages when many new messages arrive", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const initial = { ...session("b"), transcriptWindow: { anchor: "b", limit: 2 } };
  const updated = { ...session("f"), transcriptWindow: { anchor: "f", before: "d", limit: 2 } };
  load
    .mockResolvedValueOnce({
      anchor: "f",
      before: "b",
      end: "d",
      entries: [entry("c"), entry("d")],
      hasNewer: true,
    })
    .mockResolvedValueOnce({
      anchor: "f",
      before: "d",
      end: "f",
      entries: [entry("e"), entry("f")],
      hasNewer: false,
    });
  try {
    await act(async () => root.render(render(initial, [message("a"), message("b")])));
    await act(async () => root.render(render(updated, [message("e"), message("f")])));
    expect(shown(container)).toEqual(["a", "b"]);
    await act(async () => button(container, "Newer messages").click());
    expect(shown(container)).toEqual(["c", "d"]);
    await act(async () => button(container, "Newer messages").click());
    expect(shown(container)).toEqual(["e", "f"]);
    expect(load).toHaveBeenNthCalledWith(1, {
      sessionId: "session",
      anchor: "b",
      end: "b",
      limit: 2,
      direction: "newer",
    });
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("moves keyboard focus across a page boundary only when focus has not moved elsewhere", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  const other = document.body.appendChild(document.createElement("button"));
  const root = createRoot(container);
  let resolve!: (value: unknown) => void;
  load.mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    }),
  );
  const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  try {
    await act(async () => root.render(render(session(), [message("b"), message("c")])));
    const heading = container.querySelector<HTMLElement>('[data-message-heading="b"]');
    if (!heading) throw new Error("Missing message heading");
    heading.focus();
    await act(async () =>
      heading.dispatchEvent(
        new KeyboardEvent("keydown", { key: "PageUp", altKey: true, bubbles: true }),
      ),
    );
    other.focus();
    await act(async () => resolve({ anchor: "c", entries: [entry("a")] }));
    expect(document.activeElement).toBe(other);
    expect(shown(container)).toEqual(["a"]);
    load.mockResolvedValueOnce({ anchor: "c", before: "a", entries: [entry("b"), entry("c")] });
    const olderHeading = container.querySelector<HTMLElement>('[data-message-heading="a"]');
    if (!olderHeading) throw new Error("Missing older message heading");
    olderHeading.focus();
    await act(async () =>
      olderHeading.dispatchEvent(
        new KeyboardEvent("keydown", { key: "PageDown", altKey: true, bubbles: true }),
      ),
    );
    expect((document.activeElement as HTMLElement).dataset.messageHeading).toBe("b");
  } finally {
    hasFocus.mockRestore();
    await act(async () => root.unmount());
    container.remove();
    other.remove();
  }
});

it("ignores an older-page response after switching sessions", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  let resolve!: (value: unknown) => void;
  load.mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    }),
  );
  try {
    await act(async () => root.render(render(session(), [message("c")])));
    await act(async () => button(container, "Older messages").click());
    await act(async () =>
      root.render(render({ ...session(), sessionId: "other" }, [message("other")])),
    );
    await act(async () => resolve({ anchor: "c", entries: [entry("a")] }));
    expect(shown(container)).toEqual(["other"]);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("replaces a pinned page when the active history changes", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const old = {
    ...session(),
    transcriptWindow: { ...session().transcriptWindow!, revision: "old" },
  };
  const changed = {
    ...session("new"),
    transcriptWindow: { anchor: "new", limit: 2, revision: "new" },
  };
  load.mockResolvedValueOnce({ anchor: "c", entries: [entry("a")] });
  try {
    await act(async () => root.render(render(old, [message("b"), message("c")])));
    await act(async () => button(container, "Older messages").click());
    expect(shown(container)).toEqual(["a"]);
    await act(async () => root.render(render(changed, [message("new")])));
    expect(shown(container)).toEqual(["new"]);
    expect(container.textContent).not.toContain("Viewing earlier history");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("does not pin the live page when context is cleared", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const old = {
    ...session(),
    transcriptWindow: { ...session().transcriptWindow!, revision: "old" },
  };
  const cleared = { ...session(), transcriptWindow: { limit: 2, revision: "new" } };
  try {
    await act(async () => root.render(render(old, [message("b"), message("c")])));
    await act(async () => root.render(render(cleared, [])));
    expect(shown(container)).toEqual([]);
    expect(container.textContent).not.toContain("Viewing earlier history");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("does not restore an outstanding page after the active history changes", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const old = {
    ...session(),
    transcriptWindow: { ...session().transcriptWindow!, revision: "old" },
  };
  const cleared = { ...session(), transcriptWindow: { limit: 2, revision: "new" } };
  let resolve!: (value: unknown) => void;
  load.mockReturnValueOnce(new Promise((done) => (resolve = done)));
  try {
    await act(async () => root.render(render(old, [message("b"), message("c")])));
    await act(async () => button(container, "Older messages").click());
    await act(async () => root.render(render(cleared, [])));
    await act(async () => resolve({ anchor: "c", entries: [entry("a")] }));
    expect(shown(container)).toEqual([]);
    expect(container.textContent).not.toContain("Viewing earlier history");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
