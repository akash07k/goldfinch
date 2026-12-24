// @vitest-environment happy-dom
import { act, useLayoutEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { compactConversation, stopConversation } from "./conversation";
import { createLocalDraftWriter } from "../composer/draft/local-draft-writer";
import { toastForeground } from "../feedback/foreground-toast";
import { HttpError, setRemoteController, setRemoteMode } from "../platform/http";
import { startBackendSwitch } from "../platform/quit-draft";
import { useCompactionCommand } from "./use-compaction-command";
import { sendErrorText } from "../composer/draft/send-error-text";
import { createSessionReferences } from "../sessions/session-references";
import { SessionReferencesProvider } from "../sessions/session-references-provider";

vi.mock("./conversation", () => ({ compactConversation: vi.fn(), stopConversation: vi.fn() }));
vi.mock("../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
vi.mock("../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function Fixture({ active = true }: { active?: boolean }) {
  const text = useRef("/compact details");
  const revision = useRef(0);
  const mounted = useRef(true);
  const activeRef = useRef(active);
  useLayoutEffect(() => {
    activeRef.current = active;
  }, [active]);
  const [draft, setDraft] = useState("/compact details");
  const [error, setError] = useState("");
  const [writer] = useState(() =>
    createLocalDraftWriter(
      "/compact details",
      () => {},
      () => {},
    ),
  );
  const compact = useCompactionCommand({
    latestRef: text,
    revisionRef: revision,
    mounted,
    active: activeRef,
    writer,
    setText: setDraft,
    setSendError: setError,
  });
  return (
    <>
      <button onClick={() => compact.start("session", "/compact details", "details")}>
        Compact
      </button>
      <button
        onClick={() => {
          text.current = "newer draft";
          revision.current++;
          setDraft(text.current);
        }}
      >
        Edit
      </button>
      <button onClick={() => writer.setBlocked(true)}>Pause draft</button>
      <p>{draft}</p>
      <p>{error}</p>
      {compact.recovery}
    </>
  );
}

function button(name: string) {
  const result = [...document.querySelectorAll("button")].find((item) => item.textContent === name);
  if (!result) throw new Error(`Missing ${name}`);
  return result;
}

afterEach(() => {
  setRemoteMode(false);
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

it("keeps a failed compaction command separate while draft recovery is paused", async () => {
  let reject!: (error: Error) => void;
  vi.mocked(compactConversation).mockReturnValue(new Promise((_, fail) => (reject = fail)));
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Fixture />));
    await act(async () => button("Compact").click());
    await act(async () => button("Pause draft").click());
    await act(async () => reject(new Error("Connection lost")));
    expect(container.querySelector("code")?.textContent).toBe("/compact details");
    expect(container.querySelector("p")?.textContent).toBe("");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("waits for compaction when switching without stopping the conversation", async () => {
  let finish!: () => void;
  vi.mocked(compactConversation).mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );

  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  let transition: ReturnType<typeof startBackendSwitch> | undefined;
  try {
    await act(async () => root.render(<Fixture />));
    await act(async () => button("Compact").click());
    expect(compactConversation).toHaveBeenCalledWith("session", "details");
    transition = startBackendSwitch();
    await transition.prepare();
    let switched = false;
    const settled = transition.settle(false).then(() => {
      switched = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(switched).toBe(false);
    expect(stopConversation).not.toHaveBeenCalled();
    await act(async () => finish());
    await settled;
    expect(stopConversation).not.toHaveBeenCalled();
  } finally {
    finish();
    transition?.cancel();
    await act(async () => root.unmount());
    container.remove();
  }
});

it("does not attribute completed compaction to a replacement backend", async () => {
  setRemoteMode(true);
  setRemoteController("first");
  const session = {
    sessionId: "session",
    name: "Original",
    cwd: "C:\\project",
    status: "ready" as const,
    idle: true,
    inputs: [],
    diagnostics: [],
    entries: [],
  };
  const references = createSessionReferences();
  references.setConversation({ type: "conversation-state", session });
  let finish!: () => void;
  vi.mocked(compactConversation).mockReturnValue(new Promise((resolve) => (finish = resolve)));
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <SessionReferencesProvider references={references}>
          <Fixture active={false} />
        </SessionReferencesProvider>,
      ),
    );
    await act(async () => button("Compact").click());
    setRemoteController("second");
    references.setConversation({
      type: "conversation-state",
      session: { ...session, name: "Replacement" },
    });
    await act(async () => finish());
    expect(toastForeground).toHaveBeenLastCalledWith(
      "Compaction completed in session Unavailable session.",
      "success",
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("reports a blocked second command and restores a failed command without overwriting edits", async () => {
  let reject!: (error: Error) => void;
  vi.mocked(compactConversation).mockReturnValue(new Promise((_, fail) => (reject = fail)));
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Fixture />));
    await act(async () => button("Compact").click());
    await act(async () => button("Compact").click());
    expect(toastForeground).toHaveBeenLastCalledWith("Wait for compaction to finish.", "error");
    await act(async () => reject(new HttpError("Cancelled", 409, "compact-failed")));
    expect(container.textContent).toContain("/compact details");
    expect(container.textContent).toContain("Cancelled");
    expect(sendErrorText("Compaction failed: Cancelled", "Cannot send")).toBe(
      "Compaction failed: Cancelled",
    );
    expect(container.querySelectorAll("p")[1]?.textContent).toBe("Compaction failed: Cancelled");
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(toastForeground).toHaveBeenLastCalledWith("Compaction failed: Cancelled", "error");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it.each([true, false])(
  "toasts a failed compaction with a newer draft, active=%s",
  async (active) => {
    let reject!: (error: Error) => void;
    vi.mocked(compactConversation).mockReturnValue(new Promise((_, fail) => (reject = fail)));
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const references = createSessionReferences();
    const session = {
      sessionId: "session",
      cwd: "C:\\project",
      status: "ready" as const,
      idle: true,
      inputs: [],
      diagnostics: [],
      entries: [],
    };
    references.setConversation({
      type: "conversation-state",
      session: { ...session, name: "Original" },
    });
    try {
      await act(async () =>
        root.render(
          <SessionReferencesProvider references={references}>
            <Fixture active={active} />
          </SessionReferencesProvider>,
        ),
      );
      await act(async () => button("Compact").click());
      await act(async () => button("Edit").click());
      references.setConversation({
        type: "conversation-state",
        session: { ...session, name: "Renamed" },
      });
      await act(async () => reject(new HttpError("Compaction cancelled", 409, "compact-failed")));
      expect(container.textContent).toContain("newer draft");
      expect(container.textContent).toContain("/compact details");
      expect(container.querySelector('[role="alert"]')).toBeNull();
      expect(toastForeground).toHaveBeenCalledExactlyOnceWith(
        active
          ? "Compaction failed: Compaction cancelled"
          : "Compaction in session Renamed: Compaction cancelled",
        "error",
      );
      vi.stubGlobal("navigator", {
        clipboard: { writeText: vi.fn().mockRejectedValue(new Error("Copy failed")) },
      });
      await act(async () => button("Copy command").click());
      expect(container.textContent).toContain("Copy failed");
      expect(container.querySelector('[role="alert"]')).toBeNull();
      expect(toastForeground).toHaveBeenLastCalledWith("Copy failed", "error");
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  },
);
