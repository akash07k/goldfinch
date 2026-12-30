// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import type { ConversationState } from "contracts";
import { SessionStatus } from "../sessions/presentation/session-status";
import { InputRequests } from "../inputs/input-requests";
import { space } from "../sessions/presentation/progress-themes-world";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("mutes automatic progress without muting an explicit status request", async () => {
  vi.useFakeTimers();
  const notify = vi.fn();
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  Object.defineProperty(document, "ariaNotify", { configurable: true, value: notify });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const session: NonNullable<ConversationState["session"]> = {
    sessionId: "one",
    cwd: "C:\\project",
    status: "ready",
    idle: false,
    activity: "streaming",
    inputs: [],
    diagnostics: [],
    entries: [],
  };
  try {
    await act(async () =>
      root.render(
        <SessionStatus
          session={session}
          connected
          progressSpeechMuted
          feedback={{ periodicIntervalSeconds: 2 }}
        />,
      ),
    );
    await act(async () => vi.advanceTimersByTime(6000));
    expect(notify).not.toHaveBeenCalled();
    await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "F4" })));
    expect(notify).toHaveBeenCalledWith(expect.stringContaining("Session streaming."));
  } finally {
    await act(async () => root.unmount());
    container.remove();
    Reflect.deleteProperty(document, "ariaNotify");
    focus.mockRestore();
    vi.useRealTimers();
  }
});

it("pauses waiting announcements only while the matching question dialog is open", async () => {
  vi.useFakeTimers();
  const notify = vi.fn();
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  Object.defineProperty(document, "ariaNotify", { configurable: true, value: notify });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const question = {
    id: "question",
    sessionId: "one",
    method: "question-form" as const,
    toolCallId: "tool",
    form: {
      message: "Question",
      requestedSchema: {
        fieldOrder: ["reason"],
        properties: { reason: { type: "string" as const, title: "Why?" } },
      },
    },
  };
  const session: NonNullable<ConversationState["session"]> = {
    sessionId: "one",
    cwd: "C:\\project",
    status: "ready",
    idle: false,
    activity: "waiting",
    inputs: [],
    questions: [question],
    diagnostics: [],
    entries: [],
  };
  function Surface({ current }: { current: NonNullable<ConversationState["session"]> }) {
    const [openQuestion, setOpenQuestion] = useState<{ sessionId: string; id: string } | null>(
      null,
    );
    return (
      <>
        <InputRequests session={current} connected onQuestionDialogChange={setOpenQuestion} />
        <SessionStatus
          session={current}
          connected
          openQuestion={openQuestion}
          feedback={{ periodicIntervalSeconds: 2 }}
        />
      </>
    );
  }
  const click = async (label: string) => {
    const button = [...document.querySelectorAll("button")].find(
      (item) => item.textContent === label,
    );
    if (!button) throw new Error(`Missing ${label}`);
    await act(async () => button.click());
  };
  try {
    await act(async () => root.render(<Surface current={session} />));
    await act(async () => vi.advanceTimersByTime(2000));
    expect(notify).toHaveBeenLastCalledWith("Waiting for input.");
    notify.mockClear();
    await click("Answer question");
    await act(async () => vi.advanceTimersByTime(6000));
    expect(notify).not.toHaveBeenCalled();
    await act(async () => root.render(<Surface current={{ ...session, activity: "streaming" }} />));
    await act(async () => vi.advanceTimersByTime(2000));
    expect(notify).toHaveBeenCalledOnce();
    notify.mockClear();
    await act(async () => root.render(<Surface current={session} />));
    await click("Handle later");
    await act(async () => vi.advanceTimersByTime(2000));
    expect(notify).toHaveBeenLastCalledWith("Waiting for input.");
    notify.mockClear();
    await click("Answer question");
    await act(async () =>
      root.render(
        <Surface current={{ ...session, activity: "idle", idle: true, questions: [] }} />,
      ),
    );
    await act(async () => vi.advanceTimersByTime(6000));
    expect(notify).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    Reflect.deleteProperty(document, "ariaNotify");
    focus.mockRestore();
    vi.useRealTimers();
  }
});

it("pauses waiting while an inline question has focus and resumes for other activity", async () => {
  vi.useFakeTimers();
  const notify = vi.fn();
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  Object.defineProperty(document, "ariaNotify", { configurable: true, value: notify });
  const container = document.body.appendChild(document.createElement("div"));
  const target = document.body.appendChild(document.createElement("div"));
  const outside = document.body.appendChild(document.createElement("button"));
  const root = createRoot(container);
  const question = {
    id: "question",
    sessionId: "one",
    method: "question-form" as const,
    toolCallId: "tool",
    form: {
      message: "Question",
      requestedSchema: {
        fieldOrder: ["reason"],
        properties: { reason: { type: "string" as const, title: "Why?" } },
      },
    },
  };
  const session: NonNullable<ConversationState["session"]> = {
    sessionId: "one",
    cwd: "C:\\project",
    status: "ready",
    idle: false,
    activity: "waiting",
    inputs: [],
    questions: [question],
    diagnostics: [],
    entries: [],
  };
  function Surface({ current }: { current: NonNullable<ConversationState["session"]> }) {
    return (
      <>
        <InputRequests
          session={current}
          connected
          questionPresentation="inline"
          inlineQuestionsTarget={target}
        />
        <SessionStatus session={current} connected feedback={{ periodicIntervalSeconds: 2 }} />
      </>
    );
  }
  try {
    await act(async () => root.render(<Surface current={session} />));
    await act(async () => vi.advanceTimersByTime(2000));
    expect(notify).toHaveBeenLastCalledWith("Waiting for input.");
    notify.mockClear();
    const field = target.querySelector("textarea, input");
    if (!(field instanceof HTMLElement)) throw new Error("Missing inline question field.");
    await act(async () => field.focus());
    await act(async () => vi.advanceTimersByTime(6000));
    expect(notify).not.toHaveBeenCalled();
    await act(async () => outside.focus());
    await act(async () => vi.advanceTimersByTime(2000));
    expect(notify).toHaveBeenLastCalledWith("Waiting for input.");
    notify.mockClear();
    await act(async () => field.focus());
    await act(async () => root.render(<Surface current={{ ...session, activity: "streaming" }} />));
    await act(async () => vi.advanceTimersByTime(2000));
    expect(notify).toHaveBeenCalledOnce();
    notify.mockClear();
    await act(async () =>
      root.render(
        <Surface
          current={{
            ...session,
            questions: [question, { ...question, id: "other", toolCallId: "other" }],
          }}
        />,
      ),
    );
    await act(async () => vi.advanceTimersByTime(2000));
    expect(notify).toHaveBeenLastCalledWith("Waiting for input.");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    target.remove();
    outside.remove();
    Reflect.deleteProperty(document, "ariaNotify");
    focus.mockRestore();
    vi.useRealTimers();
  }
});

it("does not suppress waiting for a different session or request", async () => {
  vi.useFakeTimers();
  const notify = vi.fn();
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  Object.defineProperty(document, "ariaNotify", { configurable: true, value: notify });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const session: NonNullable<ConversationState["session"]> = {
    sessionId: "one",
    cwd: "C:\\project",
    status: "ready",
    idle: false,
    activity: "waiting",
    inputs: [],
    questions: [
      {
        id: "question",
        sessionId: "one",
        method: "question-form",
        toolCallId: "tool",
        form: {
          message: "Question",
          requestedSchema: {
            fieldOrder: ["reason"],
            properties: { reason: { type: "string", title: "Why?" } },
          },
        },
      },
    ],
    diagnostics: [],
    entries: [],
  };
  try {
    for (const openQuestion of [
      { sessionId: "other", id: "question" },
      { sessionId: "one", id: "other" },
    ]) {
      await act(async () =>
        root.render(
          <SessionStatus
            session={session}
            connected
            openQuestion={openQuestion}
            feedback={{ periodicIntervalSeconds: 2 }}
          />,
        ),
      );
      await act(async () => vi.advanceTimersByTime(2000));
      expect(notify).toHaveBeenLastCalledWith("Waiting for input.");
    }
    await act(async () =>
      root.render(
        <SessionStatus
          session={{
            ...session,
            inputs: [
              { id: "input", sessionId: "one", title: "Input", method: "confirm", message: "OK?" },
            ],
          }}
          connected
          openQuestion={{ sessionId: "one", id: "question" }}
          feedback={{ periodicIntervalSeconds: 2 }}
        />,
      ),
    );
    await act(async () => vi.advanceTimersByTime(2000));
    expect(notify).toHaveBeenLastCalledWith("Waiting for input.");
    expect(notify).toHaveBeenCalledTimes(3);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    Reflect.deleteProperty(document, "ariaNotify");
    focus.mockRestore();
    vi.useRealTimers();
  }
});

it("presents the active extension's working and status text without live regions", async () => {
  vi.useFakeTimers();
  const notify = vi.fn();
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  Object.defineProperty(document, "ariaNotify", { configurable: true, value: notify });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const session: NonNullable<ConversationState["session"]> = {
    sessionId: "one",
    cwd: "C:\\project",
    status: "ready",
    idle: false,
    activity: "streaming",
    inputs: [],
    diagnostics: [],
    entries: [],
    extensionUI: {
      statuses: [{ key: "status", text: "Indexed 3 files" }],
      workingMessage: "Indexing",
      widgets: [],
    },
  };
  try {
    await act(async () =>
      root.render(
        <SessionStatus session={session} connected feedback={{ periodicIntervalSeconds: 2 }} />,
      ),
    );
    const region = container.querySelector('[aria-label="Extension status"]')!;
    expect(region.textContent).toContain("Indexing");
    expect(region.textContent).toContain("Indexed 3 files");
    expect(region.querySelector("[aria-live]")).toBeNull();
    expect(notify).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTime(2000));
    expect(notify).toHaveBeenLastCalledWith("Indexing");
    await act(async () =>
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "F4", bubbles: true })),
    );
    expect(notify).toHaveBeenLastCalledWith(
      "Session streaming. Queue counts unavailable. Indexing",
    );
    await act(async () =>
      root.render(<SessionStatus session={{ ...session, activity: "waiting" }} connected />),
    );
    expect(container.textContent).not.toContain("Indexing");
    expect(container.textContent).toContain("Indexed 3 files");
    await act(async () =>
      root.render(
        <SessionStatus session={{ ...session, activity: "idle", idle: true }} connected />,
      ),
    );
    expect(container.textContent).not.toContain("Indexing");
    expect(container.textContent).toContain("Indexed 3 files");
    await act(async () =>
      root.render(<SessionStatus session={{ ...session, extensionUI: undefined }} connected />),
    );
    expect(container.querySelector('[aria-label="Extension status"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    Reflect.deleteProperty(document, "ariaNotify");
    focus.mockRestore();
    vi.useRealTimers();
  }
});

it("announces working messages in the chosen style", async () => {
  vi.useFakeTimers();
  const notify = vi.fn();
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  Object.defineProperty(document, "ariaNotify", { configurable: true, value: notify });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <SessionStatus
          session={{
            sessionId: "one",
            cwd: "C:\\project",
            status: "ready",
            idle: false,
            activity: "streaming",
            inputs: [],
            diagnostics: [],
            entries: [],
          }}
          connected
          feedback={{ periodicIntervalSeconds: 1, workingMessageStyle: "space" }}
        />,
      ),
    );
    await act(async () => vi.advanceTimersByTime(1000));
    expect(space.messages).toContain(notify.mock.lastCall?.[0]);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    Reflect.deleteProperty(document, "ariaNotify");
    focus.mockRestore();
    vi.useRealTimers();
  }
});

it("pairs the elapsed time with a message at intervals of a minute or more", async () => {
  vi.useFakeTimers();
  const notify = vi.fn();
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  Object.defineProperty(document, "ariaNotify", { configurable: true, value: notify });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const session: NonNullable<ConversationState["session"]> = {
    sessionId: "one",
    cwd: "C:\\project",
    status: "ready",
    idle: true,
    activity: "idle",
    inputs: [],
    diagnostics: [],
    entries: [],
  };
  const render = (current: typeof session) =>
    act(async () =>
      root.render(
        <SessionStatus
          session={current}
          connected
          feedback={{ periodicIntervalSeconds: 90, workingMessageStyle: "space" }}
        />,
      ),
    );
  try {
    await render(session);
    await render({ ...session, idle: false, activity: "streaming" });
    for (const time of ["1 minute in orbit. ", "3 minutes among the stars. "]) {
      await act(async () => vi.advanceTimersByTime(90_000));
      const spoken = String(notify.mock.lastCall?.[0]);
      expect(spoken.startsWith(time)).toBe(true);
      expect(space.messages).toContain(spoken.slice(time.length));
    }
  } finally {
    await act(async () => root.unmount());
    container.remove();
    Reflect.deleteProperty(document, "ariaNotify");
    focus.mockRestore();
    vi.useRealTimers();
  }
});

it("reports each elapsed minute once, only for work seen starting", async () => {
  vi.useFakeTimers();
  const notify = vi.fn();
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  Object.defineProperty(document, "ariaNotify", { configurable: true, value: notify });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const session: NonNullable<ConversationState["session"]> = {
    sessionId: "one",
    cwd: "C:\\project",
    status: "ready",
    idle: true,
    activity: "idle",
    inputs: [],
    diagnostics: [],
    entries: [],
  };
  const render = (current: typeof session) =>
    act(async () =>
      root.render(
        <SessionStatus session={current} connected feedback={{ periodicIntervalSeconds: 20 }} />,
      ),
    );
  const spoken = async () => {
    notify.mockClear();
    for (let index = 0; index < 6; index++) {
      await act(async () => vi.advanceTimersByTime(20_000));
    }
    return notify.mock.calls.map(([message]) => String(message));
  };
  const timed = (messages: string[]) => messages.filter((message) => /minute/u.test(message));
  try {
    await render(session);
    await render({ ...session, idle: false, activity: "streaming" });
    expect(timed(await spoken())).toEqual([
      "Still pecking, 1 minute in.",
      "2 minutes in, going strong!",
    ]);
    await render({ ...session, sessionId: "two", idle: false, activity: "streaming" });
    expect(timed(await spoken())).toEqual([]);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    Reflect.deleteProperty(document, "ariaNotify");
    focus.mockRestore();
    vi.useRealTimers();
  }
});

it("announces only the selected working session at the configured foreground interval", async () => {
  vi.useFakeTimers();
  const notify = vi.fn();
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  Object.defineProperty(document, "ariaNotify", { configurable: true, value: notify });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const session: NonNullable<ConversationState["session"]> = {
    sessionId: "one",
    cwd: "C:\\project",
    status: "ready",
    idle: false,
    activity: "streaming",
    queues: { steering: [], followUp: [] },
    inputs: [],
    diagnostics: [],
    entries: [],
  };
  try {
    await act(async () =>
      root.render(
        <SessionStatus session={session} connected feedback={{ periodicIntervalSeconds: 2 }} />,
      ),
    );
    await act(async () => vi.advanceTimersByTime(1999));
    expect(notify).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTime(1));
    for (let index = 0; index < 9; index++) {
      await act(async () => vi.advanceTimersByTime(2000));
    }
    expect(new Set(notify.mock.calls.map(([message]) => message)).size).toBe(10);
    expect(notify.mock.calls.every(([message]) => !message.includes("queued"))).toBe(true);
    notify.mockClear();
    await act(async () =>
      root.render(
        <SessionStatus
          session={{ ...session, activity: "working" }}
          connected
          feedback={{ periodicIntervalSeconds: 2 }}
        />,
      ),
    );
    for (let index = 0; index < 10; index++) {
      await act(async () => vi.advanceTimersByTime(2000));
    }
    expect(new Set(notify.mock.calls.map(([message]) => message)).size).toBe(10);
    expect(notify.mock.calls.every(([message]) => !/response/iu.test(message))).toBe(true);
    notify.mockClear();
    for (const activity of ["compacting", "stopping"] as const) {
      await act(async () =>
        root.render(
          <SessionStatus
            session={{ ...session, activity }}
            connected
            feedback={{ periodicIntervalSeconds: 2 }}
          />,
        ),
      );
      await act(async () => vi.advanceTimersByTime(2000));
      expect(notify).toHaveBeenLastCalledWith(`Session ${activity}.`);
    }
    notify.mockClear();
    await act(async () =>
      root.render(
        <SessionStatus
          session={{ ...session, activity: "waiting" }}
          connected
          feedback={{ periodicIntervalSeconds: 2 }}
        />,
      ),
    );
    await act(async () => vi.advanceTimersByTime(2000));
    expect(notify).toHaveBeenLastCalledWith("Waiting for input.");
    focus.mockReturnValue(false);
    await act(async () => window.dispatchEvent(new Event("blur")));
    await act(async () => vi.advanceTimersByTime(6000));
    expect(notify).toHaveBeenCalledOnce();
    focus.mockReturnValue(true);
    await act(async () => window.dispatchEvent(new Event("focus")));
    await act(async () => vi.advanceTimersByTime(2000));
    expect(notify).toHaveBeenCalledTimes(2);
    visibility.mockReturnValue("hidden");
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    await act(async () => vi.advanceTimersByTime(6000));
    expect(notify).toHaveBeenCalledTimes(2);
    visibility.mockReturnValue("visible");
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    await act(async () => vi.advanceTimersByTime(2000));
    expect(notify).toHaveBeenCalledTimes(3);
    await act(async () =>
      root.render(
        <SessionStatus session={session} connected feedback={{ periodicStatus: false }} />,
      ),
    );
    await act(async () => vi.advanceTimersByTime(10000));
    expect(notify).toHaveBeenCalledTimes(3);
    await act(async () =>
      root.render(<SessionStatus session={{ ...session, idle: true }} connected />),
    );
    await act(async () => vi.advanceTimersByTime(10000));
    expect(notify).toHaveBeenCalledTimes(3);
    await act(async () => root.render(<SessionStatus session={session} connected={false} />));
    await act(async () => vi.advanceTimersByTime(10000));
    expect(notify).toHaveBeenCalledTimes(3);
    await act(async () =>
      root.render(
        <SessionStatus
          session={session}
          connected
          feedback={{ periodicIntervalSeconds: 2_147_484 }}
        />,
      ),
    );
    await act(async () => vi.advanceTimersByTime(2_147_483_647));
    expect(notify).toHaveBeenCalledTimes(3);
    await act(async () => vi.advanceTimersByTime(353));
    expect(notify).toHaveBeenCalledTimes(4);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    Reflect.deleteProperty(document, "ariaNotify");
    focus.mockRestore();
    visibility.mockRestore();
    vi.useRealTimers();
  }
});
