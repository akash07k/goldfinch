// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { announceForeground } from "../feedback/foreground-announcement";
import { messageTime } from "../message-time";
import { Transcript } from "./transcript";
import { transcriptMessages, type TranscriptMessage } from "./data/transcript-messages";

vi.mock("../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
afterEach(() => vi.clearAllMocks());

function message(id: string): TranscriptMessage {
  return {
    id,
    role: "assistant",
    parts: [
      { id: `${id}:0`, type: "thinking", text: "private reasoning", streaming: false },
      { id: `${id}:1`, type: "text", text: `one two three ${id}`, streaming: false },
    ],
  };
}

function press(target: HTMLElement, digit: string) {
  target.dispatchEvent(
    new KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      altKey: true,
      key: digit,
      code: `Digit${digit}`,
    }),
  );
}

function pressLetter(target: HTMLElement, key: string) {
  target.dispatchEvent(
    new KeyboardEvent("keydown", { bubbles: true, cancelable: true, altKey: true, key }),
  );
}

it("navigates separate response groups after a queued user message is delivered", async () => {
  const container = document.createElement("div");
  const editor = document.createElement("textarea");
  editor.id = "conversation-draft";
  document.body.append(container, editor);
  const root = createRoot(container);
  const entry = (id: string, role: string, text: string) => ({
    id,
    entry: {
      type: "message",
      message: { role, content: role === "user" ? text : [{ type: "text", text }] },
    },
  });
  const messages = transcriptMessages({
    sessionId: "session",
    entries: [
      entry("user-one", "user", "First"),
      entry("assistant-one", "assistant", "First response"),
      entry("user-queued", "user", "Queued follow-up"),
      entry("assistant-two", "assistant", "Second response"),
    ],
  });
  try {
    await act(async () => root.render(<Transcript messages={messages} />));
    editor.focus();
    await act(async () => pressLetter(editor, "u"));
    expect((document.activeElement as HTMLElement).dataset.messageHeading).toBe("user-queued");
    await act(async () => pressLetter(editor, "a"));
    expect((document.activeElement as HTMLElement).dataset.messageHeading).toBe("assistant-two");
    await act(async () => {
      press(editor, "3");
      press(editor, "3");
    });
    await advance();
    expect((document.activeElement as HTMLElement).dataset.messageHeading).toBe("assistant-one");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    editor.remove();
  }
});

async function advance() {
  for (let index = 0; index < 5; index++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
  }
}

it("previews the selected message and returns to that identity after the ordering changes", async () => {
  const container = document.createElement("div");
  const editor = document.createElement("textarea");
  editor.id = "conversation-draft";
  document.body.append(container, editor);
  const root = createRoot(container);
  const messages = ["a", "b", "c", "d", "e"].map(message);
  const reading = { previewWordLimit: 2, transcriptLoadSize: 1 };
  try {
    await act(async () =>
      root.render(<Transcript messages={messages} loadSize={1} reading={reading} />),
    );
    editor.focus();
    await act(async () => press(editor, "4"));
    expect(announceForeground).toHaveBeenLastCalledWith(
      "Assistant, 4 words. one two, 2 words remaining. Thinking included.",
    );
    await act(async () =>
      root.render(
        <Transcript messages={[...messages, message("new")]} loadSize={1} reading={reading} />,
      ),
    );
    await act(async () => press(editor, "4"));
    await advance();
    expect((document.activeElement as HTMLElement).dataset.messageHeading).toBe("b");
    expect(
      [...container.querySelectorAll<HTMLElement>("[data-message-id]")].map(
        (item) => item.dataset.messageId,
      ),
    ).toEqual(["b", "c", "d", "e", "new"]);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    editor.remove();
  }
});

it("announces Markdown structure without its formatting or link destination", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const text =
    "### Results\n\n- **Ready** with [details](https://example.com/private)\n\nInline `x < 2`.\n\n```js\nrun(a + b)\n```";
  const item: TranscriptMessage = {
    id: "markdown",
    role: "assistant",
    parts: [{ id: "part", type: "text", text, streaming: false }],
  };
  try {
    await act(async () =>
      root.render(<Transcript messages={[item]} reading={{ previewMode: "full" }} />),
    );
    await act(async () => press(container, "1"));
    const announcement = vi.mocked(announceForeground).mock.lastCall?.[0] ?? "";
    expect(announcement).toContain("Heading level 3. Results");
    expect(announcement).toContain("List item. Ready with Link. details");
    expect(announcement).toContain("Inline code. x < 2");
    expect(announcement).toContain("Code block. run(a + b)");
    expect(announcement).not.toMatch(/###|\*\*|```|https:\/\/example\.com/);
    await act(async () => press(container, "1"));
    await advance();
    expect((document.activeElement as HTMLElement).dataset.messageHeading).toBe("markdown");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("limits spoken words while keeping incomplete streamed content understandable", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const item: TranscriptMessage = {
    id: "stream",
    role: "assistant",
    parts: [{ id: "part", type: "text", text: "### Results\n\n**Still working", streaming: true }],
  };
  try {
    await act(async () =>
      root.render(<Transcript messages={[item]} reading={{ previewWordLimit: 4 }} />),
    );
    await act(async () => press(container, "1"));
    expect(announceForeground).toHaveBeenLastCalledWith(
      "Assistant, 6 words. Heading level 3. Results. 2 words remaining.",
    );
    await act(async () =>
      root.render(<Transcript messages={[item]} reading={{ previewMode: "full" }} />),
    );
    await act(async () => press(container, "2"));
    await act(async () => press(container, "1"));
    expect(announceForeground).toHaveBeenLastCalledWith(
      "Assistant. Heading level 3. Results. Still working.",
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("keeps shell commands literal in message previews", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const item: TranscriptMessage = {
    id: "shell",
    role: "shell",
    parts: [
      {
        id: "command",
        type: "shell",
        command: "echo **/*.ts",
        output: "",
        cancelled: false,
        truncated: false,
        excludeFromContext: false,
      },
    ],
  };
  try {
    await act(async () =>
      root.render(<Transcript messages={[item]} reading={{ previewMode: "full" }} />),
    );
    await act(async () => press(container, "1"));
    expect(announceForeground).toHaveBeenLastCalledWith("Shell. echo **/*.ts.");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("cancels a pending jump when a newer preview or a focus change supersedes it", async () => {
  const container = document.createElement("div");
  const editor = document.createElement("textarea");
  editor.id = "conversation-draft";
  const other = document.createElement("button");
  document.body.append(container, editor, other);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(<Transcript messages={["a", "b", "c"].map(message)} loadSize={1} />),
    );
    editor.focus();
    await act(async () => {
      press(editor, "3");
      press(editor, "3");
      press(editor, "1");
    });
    await advance();
    expect(document.activeElement).toBe(editor);
    expect(announceForeground).toHaveBeenLastCalledWith(
      "Assistant. one two three c. Thinking included.",
    );
    await act(async () => {
      press(editor, "3");
      press(editor, "3");
      other.focus();
    });
    await advance();
    expect(document.activeElement).toBe(other);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    editor.remove();
    other.remove();
  }
});

it("refocuses a heading already focused and reports an absent slot", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Transcript messages={[message("a")]} />));
    const heading = container.querySelector<HTMLElement>('[data-message-heading="a"]');
    if (!heading) throw new Error("Missing message heading");
    heading.focus();
    const blur = vi.spyOn(heading, "blur");
    await act(async () => {
      press(heading, "1");
      press(heading, "1");
    });

    await advance();
    expect(blur).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(heading);
    await act(async () => press(heading, "2"));
    expect(announceForeground).toHaveBeenLastCalledWith("No message in that slot.");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it.each(["focus", "dialog", "background", "removed", "superseded"] as const)(
  "cancels a delayed return to an already-focused heading on %s",
  async (change) => {
    vi.useFakeTimers();
    const foreground = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const container = document.createElement("div");
    const other = document.createElement("button");
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    document.body.append(container, other);
    const root = createRoot(container);
    try {
      await act(async () => root.render(<Transcript messages={[message("a")]} />));
      const heading = container.querySelector<HTMLElement>('[data-message-heading="a"]')!;
      heading.focus();
      await act(async () => {
        press(heading, "1");
        press(heading, "1");
      });
      await act(async () => vi.advanceTimersByTimeAsync(25));
      expect(document.activeElement).not.toBe(heading);
      await act(async () => {
        if (change === "focus") other.focus();
        if (change === "dialog") document.body.append(dialog);
        if (change === "background") foreground.mockReturnValue(false);
        if (change === "removed") root.render(<Transcript messages={[]} />);
        if (change === "superseded") press(document.body, "1");
        await vi.advanceTimersByTimeAsync(150);
      });
      expect(document.activeElement).not.toBe(heading);
      if (change === "focus") expect(document.activeElement).toBe(other);
    } finally {
      await act(async () => root.unmount());
      container.remove();
      other.remove();
      dialog.remove();
      foreground.mockRestore();
      vi.useRealTimers();
    }
  },
);

it.each(["removed", "dialog", "session"] as const)(
  "does not jump after the target, dialog, or session changes: %s",
  async (scenario) => {
    const container = document.createElement("div");
    const editor = document.createElement("textarea");
    editor.id = "conversation-draft";
    document.body.append(container, editor);
    const root = createRoot(container);
    const messages = ["a", "b", "c"].map(message);
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    const frames = new Map<number, FrameRequestCallback>();
    let frameId = 0;
    let restoreFrames = () => {};
    try {
      await act(async () => root.render(<Transcript key="one" messages={messages} loadSize={1} />));
      const request = vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
        frames.set(++frameId, callback);
        return frameId;
      });
      const cancel = vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
        frames.delete(id);
      });
      restoreFrames = () => {
        request.mockRestore();
        cancel.mockRestore();
      };
      editor.focus();
      await act(async () => {
        press(editor, "3");
        press(editor, "3");
      });
      if (scenario === "dialog") document.body.append(dialog);
      if (scenario !== "dialog")
        await act(async () =>
          root.render(
            <Transcript
              key={scenario === "session" ? "two" : "one"}
              messages={scenario === "removed" ? messages.slice(1) : messages}
              loadSize={1}
            />,
          ),
        );
      await act(async () => {
        const scheduled = [...frames.values()];
        frames.clear();
        scheduled.forEach((callback) => callback(performance.now()));
      });
      expect(document.activeElement).toBe(editor);
      if (scenario === "removed")
        expect(announceForeground).toHaveBeenLastCalledWith(
          "The selected message is no longer available.",
        );
    } finally {
      dialog.remove();
      await act(async () => root.unmount());
      restoreFrames();
      container.remove();
      editor.remove();
    }
  },
);

it("announces an absent message in an empty session", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Transcript messages={[]} />));
    await act(async () => press(container, "1"));
    expect(announceForeground).toHaveBeenLastCalledWith("No message in that slot.");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it.each([
  [
    { previewMode: "full", previewWordLimit: 2 } as const,
    "Assistant. one two three a. Thinking included.",
  ],
  [{ previewWordLimit: 4 }, "Assistant. one two three a. Thinking included."],
  [
    { previewWordLimit: 2, announceWordCount: false },
    "Assistant. one two, 2 words remaining. Thinking included.",
  ],
])("respects preview and word-count settings", async (reading, expected) => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Transcript messages={[message("a")]} reading={reading} />));
    await act(async () => press(container, "1"));
    expect(announceForeground).toHaveBeenLastCalledWith(expected);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("announces relative or clock time in previews without changing heading timestamps", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const now = 1_700_000_000_000;
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  const items = [
    message("missing"),
    { ...message("past"), timestamp: now - 180_000 },
    { ...message("future"), timestamp: now + 120_000 },
  ];
  try {
    await act(async () => root.render(<Transcript messages={items} />));
    const heading = container.querySelector<HTMLElement>('[data-message-heading="past"]');
    const headingText = heading?.textContent;
    await act(async () => press(container, "2"));
    expect(announceForeground).toHaveBeenLastCalledWith(
      "Assistant, 3 minutes ago. one two three past. Thinking included.",
    );
    await act(async () => press(container, "1"));
    expect(announceForeground).toHaveBeenLastCalledWith(
      "Assistant, in 2 minutes. one two three future. Thinking included.",
    );
    await act(async () =>
      root.render(
        <Transcript
          messages={items}
          reading={{
            previewTime: "clock",
            previewClockWithRelative: true,
            previewClockExcludeRecent: true,
          }}
        />,
      ),
    );
    await act(async () => press(container, "2"));
    expect(announceForeground).toHaveBeenLastCalledWith(
      `Assistant, ${messageTime(items[1].timestamp!)}. one two three past. Thinking included.`,
    );
    expect(heading?.textContent).toBe(headingText);
    await act(async () => press(container, "3"));
    expect(announceForeground).toHaveBeenLastCalledWith(
      "Assistant. one two three missing. Thinking included.",
    );
  } finally {
    clock.mockRestore();
    await act(async () => root.unmount());
    container.remove();
  }
});

it.each([
  [-300_000, false, 1, true, "5 minutes ago"],
  [-3_599_999, true, 1, false, "59 minutes ago"],
  [-3_600_000, true, 1, true, "1 hour ago"],
  [-5_399_999, true, 1.5, false, "1 hour, 29 minutes ago"],
  [-5_400_000, true, 1.5, true, "1 hour, 30 minutes ago"],
  [-7_140_000, true, 1, true, "1 hour, 59 minutes ago"],
  [60_000, true, 1, true, "in 1 minute"],
] as const)(
  "announces optional local time for age %i with exclusion %s",
  async (offset, exclude, hours, includeClock, time) => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const now = 1_700_000_000_000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    const item = { ...message("a"), timestamp: now + offset };
    try {
      await act(async () =>
        root.render(
          <Transcript
            messages={[item]}
            reading={{
              previewClockWithRelative: true,
              previewClockExcludeRecent: exclude,
              previewClockRecentHours: hours,
            }}
          />,
        ),
      );
      await act(async () => press(container, "1"));
      expect(announceForeground).toHaveBeenLastCalledWith(
        `Assistant, ${time}${includeClock ? `, ${messageTime(item.timestamp)}` : ""}. one two three a. Thinking included.`,
      );
    } finally {
      clock.mockRestore();
      await act(async () => root.unmount());
      container.remove();
    }
  },
);

it("uses the same instant for relative wording and the recent-time cutoff", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const now = 1_700_000_000_000;
  const item = { ...message("a"), timestamp: now - 3_599_999 };
  const clock = vi.spyOn(Date, "now");
  try {
    await act(async () =>
      root.render(
        <Transcript
          messages={[item]}
          reading={{ previewClockWithRelative: true, previewClockExcludeRecent: true }}
        />,
      ),
    );
    clock.mockReturnValueOnce(now).mockReturnValue(now + 1);
    await act(async () => press(container, "1"));
    expect(announceForeground).toHaveBeenLastCalledWith(
      "Assistant, 59 minutes ago. one two three a. Thinking included.",
    );
  } finally {
    clock.mockRestore();
    await act(async () => root.unmount());
    container.remove();
  }
});

it("navigates to the latest user and assistant headings and returns to the composer", async () => {
  const container = document.createElement("div");
  const editor = document.createElement("textarea");
  editor.id = "conversation-draft";
  document.body.append(container, editor);
  const root = createRoot(container);
  const user: TranscriptMessage = {
    id: "user",
    role: "user",
    parts: [{ id: "user:0", type: "text", text: "Question", streaming: false }],
  };
  try {
    await act(async () =>
      root.render(<Transcript messages={[user, message("a"), message("b")]} loadSize={1} />),
    );
    editor.focus();
    await act(async () => pressLetter(editor, "u"));
    await advance();
    expect((document.activeElement as HTMLElement).dataset.messageHeading).toBe("user");
    await act(async () => pressLetter(document.activeElement as HTMLElement, "a"));
    await advance();
    expect((document.activeElement as HTMLElement).dataset.messageHeading).toBe("b");
    await act(async () => pressLetter(document.activeElement as HTMLElement, "c"));
    expect(document.activeElement).toBe(editor);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    editor.remove();
  }
});

it("opens the latest reasoning in the latest assistant response", async () => {
  const container = document.createElement("div");
  const editor = document.createElement("textarea");
  editor.id = "conversation-draft";
  document.body.append(container, editor);
  const root = createRoot(container);
  const assistant = message("a");
  assistant.parts.push({
    id: "a:last",
    type: "thinking",
    text: "Latest reasoning",
    streaming: false,
  });
  try {
    await act(async () => root.render(<Transcript messages={[assistant]} />));
    editor.focus();
    await act(async () => pressLetter(editor, "r"));
    await advance();
    const trigger = container.querySelector<HTMLButtonElement>('[data-reasoning-trigger="a:last"]');
    expect(document.activeElement).toBe(trigger);
    expect(trigger?.getAttribute("aria-expanded")).toBe("true");
    expect(container.textContent).toContain("Latest reasoning");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    editor.remove();
  }
});

it("reports missing navigation targets without moving focus", async () => {
  const container = document.createElement("div");
  const editor = document.createElement("textarea");
  editor.id = "conversation-draft";
  document.body.append(container, editor);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Transcript messages={[message("a")]} />));
    editor.focus();
    await act(async () => pressLetter(editor, "u"));
    expect(announceForeground).toHaveBeenLastCalledWith("No user message available.");
    await act(async () =>
      root.render(
        <Transcript
          messages={[
            {
              id: "x",
              role: "assistant",
              parts: [{ id: "x:0", type: "text", text: "Answer", streaming: false }],
            },
          ]}
        />,
      ),
    );
    await act(async () => pressLetter(editor, "r"));
    expect(announceForeground).toHaveBeenLastCalledWith(
      "No reasoning available in the latest assistant message.",
    );
    expect(document.activeElement).toBe(editor);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    editor.remove();
  }
});

it("lets a newer explicit navigation command supersede a pending jump", async () => {
  const container = document.createElement("div");
  const editor = document.createElement("textarea");
  editor.id = "conversation-draft";
  document.body.append(container, editor);
  const root = createRoot(container);
  const user: TranscriptMessage = { id: "user", role: "user", parts: [] };
  try {
    await act(async () =>
      root.render(<Transcript messages={[user, message("a"), message("b")]} loadSize={1} />),
    );
    editor.focus();
    await act(async () => {
      pressLetter(editor, "u");
      pressLetter(editor, "a");
    });

    await advance();
    expect((document.activeElement as HTMLElement).dataset.messageHeading).toBe("b");
    expect(container.querySelector('[data-message-id="user"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    editor.remove();
  }
});

it.each([
  { key: "'", altKey: true },
  { key: "1", code: "Digit1", ctrlKey: true },
  { key: "1", code: "Digit1", altKey: true, shiftKey: true },
])("cancels a pending message jump for session navigation: $key", async (shortcut) => {
  const container = document.createElement("div");
  const editor = document.createElement("textarea");
  editor.id = "conversation-draft";
  document.body.append(container, editor);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(<Transcript messages={["a", "b", "c"].map(message)} loadSize={1} />),
    );
    editor.focus();
    await act(async () => {
      press(editor, "3");
      press(editor, "3");
      const event = new KeyboardEvent("keydown", {
        bubbles: true,
        cancelable: true,
        ...shortcut,
      });
      event.preventDefault();
      editor.dispatchEvent(event);
    });
    await advance();
    expect(document.activeElement).toBe(editor);
    expect(container.querySelector('[data-message-id="a"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    editor.remove();
  }
});
