// @vitest-environment happy-dom
import { act, createRef } from "react";
import { createDraftRoot as createRoot } from "../../../test-support/draft-root";
import { afterEach, expect, it, vi } from "vite-plus/test";
import type { SessionBranchResult, SessionHistory } from "contracts";
import {
  createSessionBranch,
  loadSessionHistory,
  releaseClearedSession,
} from "../../../conversation/conversation";
import { announceForeground } from "../../../feedback/foreground-announcement";
import { toastForeground } from "../../../feedback/foreground-toast";
import { SessionBranch, type SessionBranchControl } from "./session-branch";
import { createSessionReferences } from "../../session-references";
import { SessionReferencesProvider } from "../../session-references-provider";
import { setRemoteController, setRemoteMode } from "../../../platform/http";

vi.mock("../../../conversation/conversation", () => ({
  createSessionBranch: vi.fn(),
  loadSessionHistory: vi.fn(),
  releaseClearedSession: vi.fn(),
}));
vi.mock("../../../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
vi.mock("../../../feedback/foreground-toast", () => ({ toastForeground: vi.fn(() => true) }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let dispose: (() => Promise<void>) | undefined;
afterEach(async () => {
  await dispose?.();
  dispose = undefined;
  setRemoteMode(false);
  vi.resetAllMocks();
});

async function setup() {
  vi.mocked(releaseClearedSession).mockResolvedValue({ status: "released" });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const control = createRef<SessionBranchControl>();
  const generation = { current: 0 };
  const switchSession = vi.fn().mockResolvedValue(true);
  const isDraftMounted = vi.fn(() => false);
  const references = createSessionReferences();
  const source = {
    sessionId: "source",
    name: "Original",
    cwd: "C:\\project",
    status: "ready" as const,
    idle: true,
    inputs: [],
    diagnostics: [],
    entries: [],
  };
  references.setConversation({ type: "conversation-state", session: source });
  await act(async () =>
    root.render(
      <SessionReferencesProvider references={references}>
        <SessionBranch
          sessionId="source"
          controlRef={control}
          generation={generation}
          isDraftMounted={isDraftMounted}
          switchSession={switchSession}
        />
      </SessionReferencesProvider>,
    ),
  );
  dispose = async () => {
    await act(async () => root.unmount());
    container.remove();
  };
  return {
    container,
    control,
    generation,
    switchSession,
    isDraftMounted,
    store: root.store,
    references,
    source,
  };
}

async function chooseFork(control: ReturnType<typeof createRef<SessionBranchControl>>) {
  vi.mocked(loadSessionHistory).mockResolvedValue({
    sessionId: "source",
    leafId: "text",
    latestUserMessageId: "text",
    entries: [
      {
        id: "text",
        parentId: null,
        label: "user: Text",
        restoresText: true,
        forkable: true,
        searchText: "Text",
        filters: ["all"],
      },
    ],
  });
  await act(async () => {
    expect(control.current?.show("source", "fork", undefined, () => true)).toBe(true);
    await Promise.resolve();
  });
  const item = [...document.body.querySelectorAll("button")].find(
    (button) => button.textContent === "user: Text",
  );
  if (!item) throw new Error("Missing fork target");
  await act(async () => {
    item.click();
    await Promise.resolve();
  });
}

it("opens a created clear destination only while the original selection and draft remain current", async () => {
  const { control, switchSession } = await setup();
  vi.mocked(createSessionBranch).mockResolvedValue({
    status: "created",
    sessionId: "destination",
    cwd: "C:\\project",
    sessionFile: "C:\\sessions\\destination.jsonl",
  });
  await act(async () => {
    expect(control.current?.show("source", "clear", undefined, () => true)).toBe(true);
    await Promise.resolve();
  });
  expect(createSessionBranch).toHaveBeenCalledWith({ sessionId: "source", kind: "clear" });
  expect(switchSession).toHaveBeenCalledWith({
    cwd: "C:\\project",
    sessionFile: "C:\\sessions\\destination.jsonl",
  });
  expect(releaseClearedSession).toHaveBeenCalledWith("source", "destination");
});

it("reports when another frontend keeps the source open", async () => {
  const { control } = await setup();
  vi.mocked(releaseClearedSession).mockResolvedValue({ status: "shared" });
  vi.mocked(createSessionBranch).mockResolvedValue({
    status: "created",
    sessionId: "destination",
    cwd: "C:\\project",
    sessionFile: "C:\\sessions\\destination.jsonl",
  });
  await act(async () => {
    expect(control.current?.show("source", "clear", undefined, () => true)).toBe(true);
    await Promise.resolve();
  });
  expect(announceForeground).toHaveBeenCalledWith(expect.stringContaining("another frontend"));
});

it("reports a source-release failure after opening the new session", async () => {
  const { control } = await setup();
  vi.mocked(releaseClearedSession).mockRejectedValue(new Error("Source has queued work."));
  vi.mocked(createSessionBranch).mockResolvedValue({
    status: "created",
    sessionId: "destination",
    cwd: "C:\\project",
    sessionFile: "C:\\sessions\\destination.jsonl",
  });
  await act(async () => {
    expect(control.current?.show("source", "clear", undefined, () => true)).toBe(true);
    await Promise.resolve();
  });
  expect(toastForeground).toHaveBeenCalledWith(
    "New session opened, but the source could not be released: Source has queued work.",
    "error",
  );
});

it("passes the full name to a clear destination", async () => {
  const { control } = await setup();
  vi.mocked(createSessionBranch).mockResolvedValue({
    status: "created",
    sessionId: "destination",
    cwd: "C:\\project",
    sessionFile: "C:\\sessions\\destination.jsonl",
  });
  await act(async () => {
    expect(control.current?.show("source", "clear", "A new conversation", () => true)).toBe(true);
    await Promise.resolve();
  });
  expect(createSessionBranch).toHaveBeenCalledWith({
    sessionId: "source",
    kind: "clear",
    name: "A new conversation",
  });
});

it("reports an extension veto without opening a destination", async () => {
  const { control, switchSession } = await setup();
  vi.mocked(createSessionBranch).mockResolvedValue({ status: "cancelled" });
  await act(async () => {
    expect(control.current?.show("source", "clear", undefined, () => true)).toBe(true);
    await Promise.resolve();
  });
  expect(switchSession).not.toHaveBeenCalled();
  expect(announceForeground).toHaveBeenCalledWith("Session creation was canceled by an extension.");
});

it("reports creation failure and warns that a destination may already exist", async () => {
  const { control, switchSession } = await setup();
  vi.mocked(createSessionBranch).mockRejectedValue(new Error("Cannot restore model."));
  await act(async () => {
    expect(control.current?.show("source", "clone", undefined, () => true)).toBe(true);
    await Promise.resolve();
  });
  expect(switchSession).not.toHaveBeenCalled();
  expect(toastForeground).toHaveBeenCalledWith(
    "Cannot restore model. Check session controls before retrying; the new session may already exist.",
    "error",
  );
  expect(announceForeground).not.toHaveBeenCalledWith(expect.stringContaining("Cannot restore"));
});

it("retains a background creation failure with its session identity", async () => {
  const { control, generation, references, source } = await setup();
  let reject!: (error: Error) => void;
  vi.mocked(createSessionBranch).mockReturnValue(new Promise((_, fail) => (reject = fail)));
  vi.mocked(toastForeground).mockReturnValueOnce(false).mockReturnValueOnce(true);
  await act(async () => {
    expect(control.current?.show("source", "clone", undefined, () => true)).toBe(true);
    await Promise.resolve();
  });
  generation.current++;
  await act(async () => reject(new Error("Cannot restore model.")));
  references.setConversation({
    type: "conversation-state",
    session: { ...source, name: "Renamed" },
  });
  await act(async () => window.dispatchEvent(new Event("focus")));
  expect(toastForeground).toHaveBeenLastCalledWith(
    "Session Renamed: Cannot restore model. Check session controls before retrying; the new session may already exist.",
    "error",
  );
  await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  expect(toastForeground).toHaveBeenCalledTimes(2);
});

it("shows a fork history load failure without an extra live region", async () => {
  const { control } = await setup();
  vi.mocked(loadSessionHistory).mockRejectedValue(new Error("Cannot load fork history"));
  await act(async () => {
    expect(control.current?.show("source", "fork", undefined, () => true)).toBe(true);
    await Promise.resolve();
  });
  expect(document.activeElement?.textContent).toBe("Fork session");
  expect(toastForeground).toHaveBeenCalledWith("Cannot load fork history", "error");
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
    "Cannot load fork history",
  );
  expect(document.querySelector('[role="dialog"] [role="alert"]')).toBeNull();
  vi.mocked(loadSessionHistory).mockResolvedValueOnce({
    sessionId: "source",
    leafId: null,
    latestUserMessageId: null,
    entries: [],
  });
  const retry = [...document.querySelectorAll("button")].find(
    (item) => item.textContent === "Retry",
  );
  if (!retry) throw new Error("Missing retry");
  await act(async () => retry.click());
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
    "No user messages with text to fork.",
  );
  expect(createSessionBranch).not.toHaveBeenCalled();
});

it("does not attribute a deferred branch failure to a replacement backend", async () => {
  setRemoteMode(true);
  setRemoteController("first");
  const { control, references, source } = await setup();
  let reject!: (error: Error) => void;
  vi.mocked(createSessionBranch).mockReturnValue(new Promise((_, fail) => (reject = fail)));
  vi.mocked(toastForeground).mockReturnValueOnce(false).mockReturnValueOnce(true);
  await act(async () => {
    expect(control.current?.show("source", "clone", undefined, () => true)).toBe(true);
    await Promise.resolve();
  });
  await act(async () => reject(new Error("Cannot restore model.")));
  setRemoteController("second");
  references.setConversation({
    type: "conversation-state",
    session: { ...source, name: "Replacement" },
  });
  await act(async () => window.dispatchEvent(new Event("focus")));
  expect(toastForeground).toHaveBeenLastCalledWith(
    "Session Unavailable session: Cannot restore model. Check session controls before retrying; the new session may already exist.",
    "error",
  );
});

it("announces fork loading and an empty result without a live region", async () => {
  const { control } = await setup();
  let resolve!: (history: SessionHistory) => void;
  vi.mocked(loadSessionHistory).mockReturnValue(new Promise((done) => (resolve = done)));
  await act(async () => {
    expect(control.current?.show("source", "fork", undefined, () => true)).toBe(true);
  });
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Loading history");
  expect(document.querySelector('[role="dialog"] [role="status"]')).toBeNull();
  expect(announceForeground).toHaveBeenCalledWith("Loading fork history.");
  await act(async () =>
    resolve({ sessionId: "source", leafId: null, latestUserMessageId: null, entries: [] }),
  );
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
    "No user messages with text to fork.",
  );
  expect(announceForeground).toHaveBeenCalledWith("No user messages with text to fork.");
});

it.each([
  ["clone", "selection"],
  ["clone", "draft"],
  ["clear", "selection"],
  ["clear", "draft"],
] as const)("keeps a late %s in the background after a %s change", async (kind, change) => {
  const { control, generation, switchSession } = await setup();
  let resolve!: (value: SessionBranchResult) => void;
  vi.mocked(createSessionBranch).mockReturnValue(new Promise((done) => (resolve = done)));
  let unchanged = true;
  await act(async () => {
    expect(control.current?.show("source", kind, undefined, () => unchanged)).toBe(true);
    await Promise.resolve();
  });
  if (change === "selection") generation.current += 2;
  else unchanged = false;
  await act(async () => {
    resolve({
      status: "created",
      sessionId: "destination",
      cwd: "C:\\project",
      sessionFile: "C:\\target.jsonl",
    });
    await Promise.resolve();
  });
  expect(switchSession).not.toHaveBeenCalled();
  expect(releaseClearedSession).not.toHaveBeenCalled();
  expect(toastForeground).toHaveBeenCalledWith("Session created in the background.", "info");
});

it("offers only eligible fork messages and warns that attachments must be reattached", async () => {
  const { control, switchSession, store } = await setup();
  const history: SessionHistory = {
    sessionId: "source",
    leafId: "image",
    latestUserMessageId: "image",
    entries: [
      {
        id: "text",
        parentId: null,
        label: "user: Text",
        restoresText: true,
        forkable: true,
        searchText: "Text",
        filters: ["all"],
      },
      {
        id: "image",
        parentId: "text",
        label: "user: Image",
        restoresText: true,
        searchText: "Image",
        filters: ["all"],
      },
      {
        id: "later",
        parentId: "image",
        label: "user: Later",
        restoresText: true,
        forkable: true,
        searchText: "Later",
        filters: ["all"],
      },
    ],
  };
  vi.mocked(loadSessionHistory).mockResolvedValue(history);
  vi.mocked(createSessionBranch).mockResolvedValue({
    status: "created",
    sessionId: "destination",
    cwd: "C:\\project",
    sessionFile: "C:\\fork.jsonl",
    selectedText: "Text",
  });
  await act(async () => {
    expect(control.current?.show("source", "fork", undefined, () => true)).toBe(true);
    await Promise.resolve();
  });
  expect(document.body.textContent).toContain("Historical attachments must be added again.");
  expect(document.body.textContent).not.toContain("user: Image");
  expect(
    [...document.body.querySelectorAll("button")]
      .map((button) => button.textContent)
      .filter((text) => text?.startsWith("user:")),
  ).toEqual(["user: Later", "user: Text"]);
  const item = [...document.body.querySelectorAll("button")].find(
    (button) => button.textContent === "user: Text",
  );
  if (!item) throw new Error("Missing eligible fork target");
  const input = document.querySelector<HTMLInputElement>("#fork-search")!;
  const type = (value: string) =>
    act(async () => {
      Reflect.set(HTMLInputElement.prototype, "value", value, input);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  expect(document.querySelector('label[for="fork-search"]')?.textContent).toBe("Search messages");
  vi.useFakeTimers();
  try {
    await type("ltr");
    expect(
      [...document.body.querySelectorAll("li button")].map((button) => button.textContent),
    ).toEqual(["user: Later"]);
    await act(async () => vi.advanceTimersByTimeAsync(500));
    expect(announceForeground).toHaveBeenLastCalledWith("1 message found.");
    await type("zzz");
    await act(async () => vi.advanceTimersByTimeAsync(500));
    expect(announceForeground).toHaveBeenLastCalledWith("No matching messages.");
    await type("");
  } finally {
    vi.useRealTimers();
  }
  const restored = [...document.body.querySelectorAll("button")].find(
    (button) => button.textContent === "user: Text",
  )!;
  await act(async () => {
    restored.click();
    await Promise.resolve();
  });
  expect(createSessionBranch).toHaveBeenCalledWith({
    sessionId: "source",
    kind: "fork",
    targetId: "text",
    expectedLeafId: "image",
  });
  expect(switchSession).toHaveBeenCalled();
  expect(store.load("C:\\fork.jsonl")?.draft).toBe("Text");
  expect(announceForeground).toHaveBeenCalledWith(
    "Fork opened. Historical attachments must be added again.",
  );
});

it("keeps focus and announces completion when fork history loads on retry", async () => {
  const { control } = await setup();
  vi.mocked(loadSessionHistory)
    .mockRejectedValueOnce(new Error("Offline"))
    .mockResolvedValueOnce({
      sessionId: "source",
      leafId: "text",
      latestUserMessageId: "text",
      entries: [
        {
          id: "text",
          parentId: null,
          label: "user: Text",
          bookmark: "start",
          restoresText: true,
          forkable: true,
          searchText: "Text",
          filters: ["all"],
        },
      ],
    });
  await act(async () => {
    void control.current?.show("source", "fork", undefined, () => true);
  });
  const retry = [...document.querySelectorAll("button")].find(
    (item) => item.textContent === "Retry",
  );
  if (!retry) throw new Error("Missing Retry");
  await act(async () => {
    retry.focus();
    retry.click();
  });
  await vi.waitFor(() => expect(document.activeElement?.textContent).toBe("Fork session"));
  expect(announceForeground).toHaveBeenLastCalledWith("Fork history loaded.");
  expect(
    [...document.querySelectorAll("button")]
      .find((item) => item.textContent === "[start] user: Text")
      ?.hasAttribute("aria-label"),
  ).toBe(false);
});

it("saves fork text locally even after switching away", async () => {
  const { control, generation, switchSession, store } = await setup();
  let resolve!: (value: SessionBranchResult) => void;
  vi.mocked(createSessionBranch).mockReturnValue(new Promise((done) => (resolve = done)));
  await chooseFork(control);
  generation.current++;
  await act(async () =>
    resolve({
      status: "created",
      sessionId: "destination",
      cwd: "C:\\project",
      sessionFile: "C:\\fork.jsonl",
      selectedText: "Text",
    }),
  );
  expect(store.load("C:\\fork.jsonl")?.draft).toBe("Text");
  expect(switchSession).not.toHaveBeenCalled();
});

it.each(["saved draft", "open editor", "storage failure"])(
  "reports a fork local-save failure without opening or overwriting its destination: %s",
  async (reason) => {
    const { control, switchSession, isDraftMounted, store } = await setup();
    const destination = {
      cwd: "C:\\project",
      sessionFile: "C:\\fork.jsonl",
      persistence: "uncertain" as const,
      draft: "Existing",
    };
    if (reason === "saved draft") store.save(destination);
    if (reason === "open editor") isDraftMounted.mockReturnValue(true);
    if (reason === "storage failure")
      vi.spyOn(store, "saveNew").mockImplementation(() => {
        throw new Error("Storage full");
      });
    vi.mocked(createSessionBranch).mockResolvedValue({
      status: "created",
      sessionId: "destination",
      cwd: destination.cwd,
      sessionFile: destination.sessionFile,
      selectedText: "Text",
    });
    await chooseFork(control);
    expect(switchSession).not.toHaveBeenCalled();
    expect(toastForeground).toHaveBeenCalledWith(
      expect.stringContaining("Session created, but the fork text could not be saved locally"),
      "error",
    );
    expect(toastForeground).toHaveBeenCalledWith(
      expect.stringContaining(destination.sessionFile),
      "error",
    );
    const review = [...document.querySelectorAll("button")].find((item) =>
      item.textContent?.includes("Review unsaved fork text"),
    );
    if (!review) throw new Error("Missing unsaved fork recovery");
    await act(async () => review.click());
    const dialog = document.querySelector('[role="dialog"]');
    expect(document.activeElement?.textContent).toBe("Unsaved fork text");
    expect(dialog?.textContent).toContain(destination.sessionFile);
    expect(dialog?.textContent).toContain("source history");
    expect(dialog?.querySelector<HTMLTextAreaElement>("textarea")?.value).toBe("Text");
    const close = [...dialog!.querySelectorAll("button")].find(
      (item) => item.textContent === "Close",
    );
    if (!close) throw new Error("Missing close");
    await act(async () => close.click());
    await act(async () => review.click());
    expect(document.querySelector<HTMLTextAreaElement>('[role="dialog"] textarea')?.value).toBe(
      "Text",
    );
    expect(createSessionBranch).toHaveBeenCalledTimes(1);
    if (reason === "saved draft")
      expect(store.load(destination.sessionFile)?.draft).toBe("Existing");
    const composer = document.createElement("textarea");
    composer.id = "conversation-draft";
    document.body.append(composer);
    const discard = [...document.querySelectorAll('[role="dialog"] button')].find(
      (item) => item.textContent === "Discard text",
    ) as HTMLButtonElement;
    await act(async () => discard.click());
    await vi.waitFor(() => expect(document.activeElement).toBe(composer));
    expect(document.body.textContent).not.toContain("Review unsaved fork text");
    composer.remove();
  },
);
