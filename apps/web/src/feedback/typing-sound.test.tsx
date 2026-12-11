// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import type { ConversationState, FeedbackSettings } from "contracts";
import { SessionStatus } from "../sessions/presentation/session-status";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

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

function fixture() {
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  const invoke = vi.fn(
    async (_command: string, _args?: Record<string, unknown>): Promise<unknown> => undefined,
  );
  const report = vi.fn();
  Object.defineProperty(window, "__TAURI__", { configurable: true, value: { core: { invoke } } });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  function render(
    selected: ConversationState["session"],
    feedback?: FeedbackSettings,
    connected = true,
    connection = "2",
  ) {
    return act(async () =>
      root.render(
        <SessionStatus
          session={selected}
          connected={connected}
          feedback={feedback}
          typingConnection={connection}
          reportTyping={report}
        />,
      ),
    );
  }
  function commands() {
    return invoke.mock.calls
      .filter(([command]) => command.endsWith("|feedback_typing"))
      .map(([, args]) => args!);
  }
  async function cleanup() {
    await act(async () => root.unmount());
    container.remove();
    Reflect.deleteProperty(window, "__TAURI__");
    focus.mockRestore();
    visibility.mockRestore();
  }
  return { focus, visibility, invoke, report, render, commands, cleanup };
}

it("sends selected streaming intent independently of browser focus", async () => {
  const f = fixture();
  try {
    await f.render(session);
    expect(f.commands()).toHaveLength(1);
    expect(f.commands()[0]).toMatchObject({
      connection: "2",
      theme: "finch",
      pauseMs: undefined,
    });
    await f.render({ ...session, sessionId: "two" });
    expect(f.commands().map((command) => command.theme)).toEqual(["finch", null, "finch"]);
    expect(BigInt(f.commands()[1]!.sequence as string)).toBeLessThan(
      BigInt(f.commands()[2]!.sequence as string),
    );
    f.focus.mockReturnValue(false);
    await act(async () => window.dispatchEvent(new Event("blur")));
    f.focus.mockReturnValue(true);
    await act(async () => window.dispatchEvent(new Event("focus")));
    f.visibility.mockReturnValue("hidden");
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    f.visibility.mockReturnValue("visible");
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    expect(f.commands().map((command) => command.theme)).toEqual(["finch", null, "finch"]);
    await f.render({ ...session, activity: "waiting" });
    expect(f.commands().at(-1)?.theme).toBeNull();
    const count = f.commands().length;
    await f.render(session, { typingSound: false });
    await f.render(session, undefined, false);
    expect(f.commands()).toHaveLength(count);
    expect(f.report).not.toHaveBeenCalled();
  } finally {
    await f.cleanup();
  }
});

it("updates the pause during generation without allowing an older stop to win", async () => {
  const f = fixture();
  try {
    await f.render(session, { generationSoundPauseMs: 300 });
    await f.render(session, { generationSoundPauseMs: 20_000 });
    expect(f.commands().map(({ theme, pauseMs }) => [theme, pauseMs])).toEqual([
      ["finch", 300],
      [null, 300],
      ["finch", 20_000],
    ]);
    expect(BigInt(f.commands()[1]!.sequence as string)).toBeLessThan(
      BigInt(f.commands()[2]!.sequence as string),
    );
  } finally {
    await f.cleanup();
  }
});

it("sends a newer stop without waiting for a pending start", async () => {
  const f = fixture();
  let release!: (value: unknown) => void;
  f.invoke.mockImplementationOnce(() => new Promise((resolve) => (release = resolve)));
  try {
    await f.render(session);
    await f.render({ ...session, activity: "waiting" });
    expect(f.commands().map((command) => command.theme)).toEqual(["finch", null]);
    expect(BigInt(f.commands()[0]!.sequence as string)).toBeLessThan(
      BigInt(f.commands()[1]!.sequence as string),
    );
    await act(async () => release(undefined));
    expect(f.report).not.toHaveBeenCalled();
  } finally {
    await f.cleanup();
  }
});

it("reports native playback failures", async () => {
  const f = fixture();
  f.invoke.mockImplementation(async () => {
    throw new Error("device unavailable");
  });
  try {
    await f.render(session);
    expect(f.report).toHaveBeenCalledWith("Cannot play generation sound: device unavailable");
  } finally {
    await f.cleanup();
  }
});

it("reports a failed stop while the same session and feedback connection remain active", async () => {
  const f = fixture();
  let rejectStop!: (error: Error) => void;
  f.invoke.mockImplementation((_command, args) =>
    args?.theme === null
      ? new Promise((_, reject) => (rejectStop = reject))
      : Promise.resolve(undefined),
  );
  try {
    await f.render(session);
    await f.render({ ...session, activity: "waiting" });
    await act(async () => rejectStop(new Error("worker unavailable")));
    expect(f.report).toHaveBeenCalledOnce();
    expect(f.report).toHaveBeenCalledWith("Cannot stop generation sound: worker unavailable");
  } finally {
    await f.cleanup();
  }
});

it.each(["new intent", "other session", "new connection", "unmount"])(
  "does not report a stop failure superseded by %s",
  async (change) => {
    const f = fixture();
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    let rejectStop!: (error: Error) => void;
    f.invoke.mockImplementation((_command, args) =>
      args?.theme === null
        ? new Promise((_, reject) => {
            rejectStop ??= reject;
          })
        : Promise.resolve(undefined),
    );
    try {
      await f.render(session);
      if (change === "new intent") await f.render(session, { generationSoundPauseMs: 300 });
      else if (change === "other session")
        await f.render({ ...session, sessionId: "two", activity: "waiting" });
      else if (change === "new connection")
        await f.render({ ...session, activity: "waiting" }, undefined, true, "3");
      else await f.cleanup();
      await act(async () => rejectStop(new Error("old stop failed")));
      expect(f.report).not.toHaveBeenCalled();
      expect(logged).toHaveBeenCalledWith("Cannot stop generation sound: old stop failed");
    } finally {
      if (change !== "unmount") await f.cleanup();
      logged.mockRestore();
    }
  },
);
