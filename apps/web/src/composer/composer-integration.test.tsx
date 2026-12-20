// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { ComposerSendKey, ConversationState } from "contracts";
import {
  loadCommandArguments,
  loadSessionCommands,
  loadSessionPaths,
  sendConversation,
} from "../conversation/conversation";
import { hasVisualLine } from "./completion/composer-caret-lines";
import { announceForeground } from "../feedback/foreground-announcement";
import { createLocalDrafts } from "./draft/local-drafts";
import { memoryStorage } from "../test-support/memory-storage";
import { input, key, renderComposer } from "./composer-integration.fixture";

vi.mock("./completion/composer-caret-lines", () => ({ hasVisualLine: vi.fn() }));
vi.mock("../conversation/conversation", () => ({
  acknowledgeQueueRecall: vi.fn(),
  loadCommandArguments: vi.fn(),
  loadSessionCommands: vi.fn(),
  loadSessionPaths: vi.fn(),
  loadSessionHistory: vi.fn(),
  navigateSessionHistory: vi.fn(),
  recallConversationQueues: vi.fn(),
  sendConversation: vi.fn(),
  stopConversation: vi.fn(),
  stopConversationForHistory: vi.fn(),
}));
vi.mock("../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
vi.mock("../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const pathResult = (path: string) => ({ items: [{ path, directory: false }], warnings: [] });
const selection = {
  cwd: "C:\\project",
  sessionFile: "C:\\session.jsonl",
  persistence: "persisted" as const,
  draft: "",
};
const session: NonNullable<ConversationState["session"]> = {
  sessionId: "session",
  cwd: selection.cwd,
  sessionFile: selection.sessionFile,
  status: "ready",
  idle: true,
  inputs: [],
  diagnostics: [],
  entries: [],
};
let root: Root;
let container: HTMLDivElement;
let drafts: ReturnType<typeof createLocalDrafts>;
let storage: Storage;

async function render(sendKey: ComposerSendKey = "enter", current = session) {
  if (!container) {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  }
  return renderComposer(root, container, drafts, selection, current, sendKey);
}

beforeEach(() => {
  storage = memoryStorage();
  drafts = createLocalDrafts(storage, "backend", "frontend");
  vi.mocked(hasVisualLine).mockImplementation((editor, direction) =>
    direction === "up"
      ? editor.value.slice(0, editor.selectionStart).includes("\n")
      : editor.value.slice(editor.selectionEnd).includes("\n"),
  );
  vi.mocked(sendConversation).mockResolvedValue();
  vi.mocked(loadSessionCommands).mockResolvedValue({
    sessionId: "session",
    commands: [
      { name: "tree", source: "builtin" },
      { name: "fixture", source: "extension" },
    ],
  });
  vi.mocked(loadSessionPaths).mockResolvedValue({ items: [], warnings: [] });
  vi.mocked(loadCommandArguments).mockResolvedValue([]);
});

afterEach(async () => {
  if (root) await act(async () => root.unmount());
  container?.remove();
  container = undefined!;
  root = undefined!;
  vi.resetAllMocks();
});

it("writes composer edits locally", async () => {
  const editor = await render();
  await input(editor, "local text");
  expect(drafts.load(selection.sessionFile)?.draft).toBe("local text");
});

it("clears only the sender's local draft after an accepted send", async () => {
  const other = createLocalDrafts(storage, "backend", "other-frontend");
  other.save({ ...selection, draft: "another draft" });
  const editor = await render();
  await input(editor, "send this");
  await key(editor, "Enter");
  expect(sendConversation).toHaveBeenCalledWith({ sessionId: "session", text: "send this" });
  expect(drafts.load(selection.sessionFile)?.draft).toBe("");
  expect(other.load(selection.sessionFile)?.draft).toBe("another draft");
});

it.each(["enter", "ctrl-enter"] as const)(
  "accepts a suggestion before submitting in %s mode",
  async (sendKey) => {
    const editor = await render(sendKey);
    const description = document.getElementById(editor.getAttribute("aria-describedby")!);
    expect(description?.textContent).toBe(
      `${sendKey === "enter" ? "Enter" : "Ctrl+Enter"} sends, or accepts the highlighted suggestion.`,
    );
    await input(editor, "/fi");
    await vi.waitFor(() => expect(document.body.textContent).toContain("/fixture"));
    await key(editor, "Enter", { ctrlKey: sendKey === "ctrl-enter" });
    expect(editor.value).toBe("/fixture ");
    expect(editor.selectionStart).toBe(editor.value.length);
    expect(document.activeElement).toBe(editor);
    expect(sendConversation).not.toHaveBeenCalled();
  },
);

it("accepts with Tab and Ctrl+Q, but sends typed text with explicit buttons", async () => {
  const editor = await render();
  await input(editor, "/fi");
  await vi.waitFor(() => expect(document.body.textContent).toContain("/fixture"));
  await key(editor, "Tab");
  expect(editor.value).toBe("/fixture ");
  await input(editor, "/fi");
  await vi.waitFor(() => expect(document.body.textContent).toContain("/fixture"));
  await key(editor, "q", { ctrlKey: true });
  expect(editor.value).toBe("/fixture ");
  expect(sendConversation).not.toHaveBeenCalled();
  await input(editor, "/fi");
  await vi.waitFor(() => expect(document.body.textContent).toContain("/fixture"));
  const button = [...container.querySelectorAll("button")].find(
    (item) => item.textContent === "Follow-up",
  );
  if (!button) throw new Error("Missing follow-up button");
  await act(async () => button.click());
  expect(sendConversation).toHaveBeenCalledWith({
    sessionId: "session",
    text: "/fi",
    mode: "followUp",
  });
});

it("discards stale results and reports path errors", async () => {
  let finish!: (value: Awaited<ReturnType<typeof loadSessionPaths>>) => void;
  vi.mocked(loadSessionPaths).mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
  const editor = await render();
  await input(editor, "first @a");
  await input(editor, "new text");
  await act(async () => finish(pathResult("old.txt")));
  expect(document.body.textContent).not.toContain("old.txt");
  vi.mocked(loadSessionPaths).mockRejectedValue(new Error("Cannot read directory"));
  await input(editor, "@missing/");
  await vi.waitFor(() => expect(container.textContent).toContain("Cannot read directory"));
});

it("keeps matching suggestions and accessibility focus stable while refreshing", async () => {
  let finish!: (value: Awaited<ReturnType<typeof loadSessionCommands>>) => void;
  const editor = await render();
  await input(editor, "/fi");
  await vi.waitFor(() => expect(document.body.textContent).toContain("/fixture"));
  vi.mocked(announceForeground).mockClear();
  const active = editor.getAttribute("aria-activedescendant");
  const option = document.getElementById(active ?? "");
  const changes: MutationRecord[] = [];
  const observer = new MutationObserver((records) => changes.push(...records));
  observer.observe(editor, { attributes: true, attributeFilter: ["aria-activedescendant"] });
  vi.mocked(loadSessionCommands).mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));

  await input(editor, "/fix");
  expect(editor.getAttribute("aria-expanded")).toBe("true");
  expect(document.getElementById(active ?? "")).toBe(option);
  expect(document.body.textContent).toContain("/fixture");

  await act(async () =>
    finish({ sessionId: "session", commands: [{ name: "fixture", source: "extension" }] }),
  );
  await vi.waitFor(() => expect(document.body.textContent).toContain("/fixture"));
  observer.disconnect();
  expect(changes).toEqual([]);
  expect(announceForeground).not.toHaveBeenCalled();
  expect(editor.getAttribute("aria-activedescendant")).toBe(active);
  expect(document.activeElement).toBe(editor);
});

it.each(["Tab", "Enter", "Ctrl+Q", "click"])(
  "keeps the command focused but prevents %s while initial arguments load",
  async (action) => {
    let finish!: (value: Awaited<ReturnType<typeof loadCommandArguments>>) => void;
    const editor = await render();
    await input(editor, "/fixture");
    await vi.waitFor(() => expect(document.body.textContent).toContain("/fixture"));
    const active = editor.getAttribute("aria-activedescendant");
    const option = document.getElementById(active ?? "");
    expect(option).not.toBeNull();
    const changes: MutationRecord[] = [];
    const observer = new MutationObserver((records) => changes.push(...records));
    observer.observe(editor, {
      attributes: true,
      attributeFilter: ["aria-activedescendant", "aria-expanded"],
    });
    vi.mocked(loadCommandArguments).mockReturnValueOnce(
      new Promise((resolve) => (finish = resolve)),
    );

    await input(editor, "/fixture ");
    observer.disconnect();
    expect(editor.getAttribute("aria-activedescendant")).toBe(active);
    expect(document.getElementById(active ?? "")).toBe(option);
    expect(editor.getAttribute("aria-expanded")).toBe("true");
    expect(changes).toEqual([]);
    vi.mocked(announceForeground).mockClear();
    if (action === "click") await act(async () => option?.click());
    else if (action === "Ctrl+Q") await key(editor, "q", { ctrlKey: true });
    else await key(editor, action);
    expect(editor.value).toBe("/fixture ");
    expect(sendConversation).not.toHaveBeenCalled();
    expect(announceForeground).toHaveBeenCalledWith("Waiting for suggestions.");

    observer.observe(editor, { attributes: true, attributeFilter: ["aria-activedescendant"] });
    await act(async () => finish([{ value: "authorize", label: "authorize" }]));
    observer.disconnect();
    expect(editor.value).toBe("/fixture ");
    expect(document.body.textContent).toContain("authorize");
    const next = editor.getAttribute("aria-activedescendant");
    expect(next).not.toBe(active);
    expect(document.getElementById(next ?? "")?.textContent).toBe("authorize");
    expect(changes).toHaveLength(1);
    await key(editor, "Tab");
    expect(editor.value).toBe("/fixture authorize");
  },
);

it("retains the command through successive argument requests and ignores stale results", async () => {
  let finishOld!: (value: Awaited<ReturnType<typeof loadCommandArguments>>) => void;
  let finish!: (value: Awaited<ReturnType<typeof loadCommandArguments>>) => void;
  const editor = await render();
  await input(editor, "/fixture");
  await vi.waitFor(() => expect(document.body.textContent).toContain("/fixture"));
  const active = editor.getAttribute("aria-activedescendant");
  const option = document.getElementById(active ?? "");
  vi.mocked(loadCommandArguments)
    .mockReturnValueOnce(new Promise((resolve) => (finishOld = resolve)))
    .mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));

  await input(editor, "/fixture ");
  await input(editor, "/fixture a");
  expect(editor.getAttribute("aria-activedescendant")).toBe(active);
  expect(document.getElementById(active ?? "")).toBe(option);
  await act(async () => finishOld([{ value: "old", label: "Old" }]));
  expect(document.body.textContent).not.toContain("Old");
  await act(async () => finish([{ value: "authorize", label: "authorize" }]));
  expect(document.body.textContent).toContain("authorize");
  expect(editor.value).toBe("/fixture a");
});

it("dismisses a retained command while initial arguments load", async () => {
  let finish!: (value: Awaited<ReturnType<typeof loadCommandArguments>>) => void;
  const editor = await render();
  await input(editor, "/fixture");
  await vi.waitFor(() => expect(document.body.textContent).toContain("/fixture"));
  vi.mocked(loadCommandArguments).mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
  await input(editor, "/fixture ");
  await key(editor, "Escape");
  await act(async () => finish([{ value: "authorize", label: "authorize" }]));
  expect(editor.getAttribute("aria-expanded")).not.toBe("true");
  expect(document.body.textContent).not.toContain("authorize");
  expect(editor.value).toBe("/fixture ");
});

it("closes the retained command when initial arguments are empty", async () => {
  let finish!: (value: Awaited<ReturnType<typeof loadCommandArguments>>) => void;
  const editor = await render();
  await input(editor, "/fixture");
  await vi.waitFor(() => expect(document.body.textContent).toContain("/fixture"));
  vi.mocked(loadCommandArguments).mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
  await input(editor, "/fixture ");
  await act(async () => finish([]));
  expect(editor.getAttribute("aria-expanded")).not.toBe("true");
  expect(announceForeground).toHaveBeenCalledWith("No suggestions.");
  await key(editor, "Enter");
  expect(sendConversation).toHaveBeenCalledWith({ sessionId: "session", text: "/fixture " });
});

it("keeps the active argument suggestion stable when the same result is refreshed", async () => {
  const suggestion = { value: "authorize", label: "authorize" };
  let finishOld!: (value: Awaited<ReturnType<typeof loadCommandArguments>>) => void;
  let finish!: (value: Awaited<ReturnType<typeof loadCommandArguments>>) => void;
  vi.mocked(loadCommandArguments).mockResolvedValueOnce([suggestion]);
  const editor = await render();
  await input(editor, "/fixture a");
  await vi.waitFor(() => expect(document.body.textContent).toContain("authorize"));
  const active = editor.getAttribute("aria-activedescendant");
  const option = document.getElementById(active ?? "");
  const changes: MutationRecord[] = [];
  const observer = new MutationObserver((records) => changes.push(...records));
  observer.observe(editor, {
    attributes: true,
    attributeFilter: ["aria-activedescendant", "aria-expanded"],
  });
  const list = option?.closest('[role="listbox"]');
  if (!list) throw new Error("Missing suggestion list");
  observer.observe(list, {
    attributes: true,
    subtree: true,
    attributeFilter: ["aria-busy", "aria-disabled", "aria-selected"],
  });
  vi.mocked(loadCommandArguments)
    .mockReturnValueOnce(new Promise((resolve) => (finishOld = resolve)))
    .mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));

  await input(editor, "/fixture au");
  await input(editor, "/fixture aut");
  await act(async () => finishOld([{ value: "old", label: "old result" }]));
  expect(document.body.textContent).not.toContain("old result");
  await act(async () => finish([suggestion]));
  observer.disconnect();

  expect(document.getElementById(active ?? "")).toBe(option);
  expect(editor.getAttribute("aria-activedescendant")).toBe(active);
  expect(changes).toEqual([]);
  expect(document.activeElement).toBe(editor);
});

it("announces changed argument results without repeating unchanged results", async () => {
  const first = {
    value: "authorize",
    label: "authorize",
    description: "Allow this session",
  };
  vi.mocked(loadCommandArguments).mockResolvedValueOnce([
    first,
    { value: "onboard", label: "onboard" },
  ]);
  const editor = await render();
  await input(editor, "/fixture ");
  await vi.waitFor(() => expect(document.body.textContent).toContain("onboard"));
  const active = editor.getAttribute("aria-activedescendant");
  vi.mocked(announceForeground).mockClear();
  vi.mocked(loadCommandArguments).mockResolvedValueOnce([first]);
  await input(editor, "/fixture a");
  await vi.waitFor(() =>
    expect(announceForeground).toHaveBeenCalledExactlyOnceWith(
      "authorize — Allow this session 1 of 1",
    ),
  );
  expect(editor.getAttribute("aria-activedescendant")).toBe(active);

  vi.mocked(announceForeground).mockClear();
  vi.mocked(loadCommandArguments).mockResolvedValueOnce([first]);
  await input(editor, "/fixture au");
  await vi.waitFor(() => expect(loadCommandArguments).toHaveBeenCalledTimes(3));
  expect(announceForeground).not.toHaveBeenCalled();
});

it("lets virtual focus announce a replacement argument without duplicating it", async () => {
  vi.mocked(loadCommandArguments).mockResolvedValueOnce([{ value: "old", label: "Old" }]);
  const editor = await render();
  await input(editor, "/fixture o");
  await vi.waitFor(() => expect(document.body.textContent).toContain("Old"));
  const active = editor.getAttribute("aria-activedescendant");
  vi.mocked(announceForeground).mockClear();
  vi.mocked(loadCommandArguments).mockResolvedValueOnce([{ value: "new", label: "New" }]);
  await input(editor, "/fixture n");
  await vi.waitFor(() => expect(document.body.textContent).toContain("New"));
  expect(editor.getAttribute("aria-activedescendant")).not.toBe(active);
  expect(announceForeground).not.toHaveBeenCalled();
});

it.each(["Tab", "Enter", "Ctrl+Q", "click"])(
  "confirms a queued argument selected with %s before applying it",
  async (action) => {
    let finish!: (value: Awaited<ReturnType<typeof loadCommandArguments>>) => void;
    vi.mocked(loadCommandArguments).mockResolvedValueOnce([{ value: "old", label: "Old" }]);
    const editor = await render();
    await input(editor, "/fixture o");
    await vi.waitFor(() => expect(document.body.textContent).toContain("Old"));
    vi.mocked(loadCommandArguments).mockReturnValueOnce(
      new Promise((resolve) => (finish = resolve)),
    );
    await input(editor, "/fixture op");
    const option = document.querySelector<HTMLElement>('[role="option"]');
    expect(option?.getAttribute("aria-disabled")).toBeNull();
    expect(option?.closest('[role="listbox"]')?.getAttribute("aria-busy")).toBeNull();
    vi.mocked(announceForeground).mockClear();
    if (action === "click") await act(async () => option?.click());
    else if (action === "Ctrl+Q") await key(editor, "q", { ctrlKey: true });
    else await key(editor, action);
    expect(editor.value).toBe("/fixture op");
    expect(editor.getAttribute("aria-expanded")).toBe("true");
    expect(sendConversation).not.toHaveBeenCalled();
    expect(announceForeground).toHaveBeenCalledWith("Waiting for updated suggestions.");
    await act(async () => finish([{ value: "old", label: "Old" }]));
    expect(editor.value).toBe("/fixture old");
    expect(sendConversation).not.toHaveBeenCalled();
  },
);

it("does not apply a queued argument that is no longer offered", async () => {
  let finish!: (value: Awaited<ReturnType<typeof loadCommandArguments>>) => void;
  vi.mocked(loadCommandArguments).mockResolvedValueOnce([{ value: "old", label: "Old" }]);
  const editor = await render();
  await input(editor, "/fixture o");
  await vi.waitFor(() => expect(document.body.textContent).toContain("Old"));
  vi.mocked(loadCommandArguments).mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
  await input(editor, "/fixture op");
  await key(editor, "Tab");
  await act(async () => finish([{ value: "open", label: "Open" }]));
  expect(editor.value).toBe("/fixture op");
  expect(announceForeground).toHaveBeenCalledWith("That suggestion is no longer available.");
  await key(editor, "Tab");
  expect(editor.value).toBe("/fixture open");
});

it("preserves the highlighted argument when refreshed results reorder", async () => {
  const first = { value: "authorize", label: "authorize" };
  const second = { value: "onboard", label: "onboard" };
  let finish!: (value: Awaited<ReturnType<typeof loadCommandArguments>>) => void;
  vi.mocked(loadCommandArguments).mockResolvedValueOnce([first, second]);
  const editor = await render();
  await input(editor, "/fixture ");
  await vi.waitFor(() => expect(document.body.textContent).toContain("onboard"));
  await key(editor, "ArrowDown");
  const active = editor.getAttribute("aria-activedescendant");
  vi.mocked(loadCommandArguments).mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
  await input(editor, "/fixture o");
  await act(async () => finish([second, first]));
  expect(editor.getAttribute("aria-activedescendant")).toBe(active);
  await key(editor, "Tab");
  expect(editor.value).toBe("/fixture onboard");
});

it("closes retained arguments when the latest response has no suggestions", async () => {
  let finish!: (value: Awaited<ReturnType<typeof loadCommandArguments>>) => void;
  vi.mocked(loadCommandArguments).mockResolvedValueOnce([{ value: "old", label: "Old" }]);
  const editor = await render();
  await input(editor, "/fixture o");
  await vi.waitFor(() => expect(document.body.textContent).toContain("Old"));
  vi.mocked(loadCommandArguments).mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
  await input(editor, "/fixture none");
  await act(async () => finish([]));
  expect(editor.getAttribute("aria-expanded")).not.toBe("true");
  expect(document.body.textContent).not.toContain("Old");
  expect(announceForeground).toHaveBeenCalledWith("No suggestions.");
  await key(editor, "Enter");
  expect(sendConversation).toHaveBeenCalledWith({ sessionId: "session", text: "/fixture none" });
});

it.each(["Escape", "Send"])("allows %s while argument suggestions refresh", async (action) => {
  let finish!: (value: Awaited<ReturnType<typeof loadCommandArguments>>) => void;
  let finishSend!: () => void;
  vi.mocked(loadCommandArguments).mockResolvedValueOnce([{ value: "old", label: "Old" }]);
  const editor = await render();
  await input(editor, "/fixture o");
  await vi.waitFor(() => expect(document.body.textContent).toContain("Old"));
  vi.mocked(loadCommandArguments).mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
  await input(editor, "/fixture op");
  await key(editor, "Tab");
  if (action === "Escape") {
    await key(editor, "Escape");
  } else {
    vi.mocked(sendConversation).mockReturnValueOnce(
      new Promise((resolve) => (finishSend = resolve)),
    );
    const send = [...container.querySelectorAll("button")].find(
      (item) => item.textContent === "Send",
    );
    if (!send) throw new Error("Missing Send button");
    await act(async () => send.click());
    expect(sendConversation).toHaveBeenCalledWith({ sessionId: "session", text: "/fixture op" });
  }
  await act(async () => finish([{ value: "old", label: "Old" }]));
  expect(editor.value).not.toBe("/fixture old");
  if (action === "Send") await act(async () => finishSend());
});

it("cancels a queued argument when the user types again", async () => {
  let finishOld!: (value: Awaited<ReturnType<typeof loadCommandArguments>>) => void;
  let finish!: (value: Awaited<ReturnType<typeof loadCommandArguments>>) => void;
  vi.mocked(loadCommandArguments).mockResolvedValueOnce([{ value: "old", label: "Old" }]);
  const editor = await render();
  await input(editor, "/fixture o");
  await vi.waitFor(() => expect(document.body.textContent).toContain("Old"));
  vi.mocked(loadCommandArguments)
    .mockReturnValueOnce(new Promise((resolve) => (finishOld = resolve)))
    .mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
  await input(editor, "/fixture op");
  await key(editor, "Tab");
  await input(editor, "/fixture ope");
  await act(async () => finishOld([{ value: "old", label: "Old" }]));
  await act(async () => finish([{ value: "old", label: "Old" }]));
  expect(editor.value).toBe("/fixture ope");
});

it("clears retained arguments when their refresh fails", async () => {
  let fail!: (reason: Error) => void;
  vi.mocked(loadCommandArguments).mockResolvedValueOnce([{ value: "old", label: "Old" }]);
  const editor = await render();
  await input(editor, "/fixture o");
  await vi.waitFor(() => expect(document.body.textContent).toContain("Old"));
  vi.mocked(loadCommandArguments).mockReturnValueOnce(new Promise((_, reject) => (fail = reject)));
  await input(editor, "/fixture op");
  await key(editor, "Tab");
  await act(async () => fail(new Error("Cannot load arguments")));
  expect(editor.getAttribute("aria-expanded")).not.toBe("true");
  expect(editor.value).toBe("/fixture op");
  expect(document.body.textContent).not.toContain("Old");
  expect(container.textContent).toContain("Cannot load suggestions: Cannot load arguments");
});

it("updates virtual focus for a replaced highlight without extra announcements", async () => {
  vi.mocked(loadSessionCommands).mockResolvedValue({
    sessionId: "session",
    commands: [
      { name: "tree", source: "builtin" },
      { name: "model", source: "builtin" },
      { name: "skill:more", source: "skill", description: "More help" },
    ],
  });
  const editor = await render();
  await input(editor, "/");
  await vi.waitFor(() => expect(document.body.textContent).toContain("/model"));
  const previous = editor.getAttribute("aria-activedescendant");
  vi.mocked(announceForeground).mockClear();
  await input(editor, "/mo");
  const current = editor.getAttribute("aria-activedescendant");
  expect(current).not.toBe(previous);
  expect(document.getElementById(current ?? "")?.textContent).toBe("/model");
  await key(editor, "ArrowDown");
  expect(editor.getAttribute("aria-activedescendant")).not.toBe(current);
  expect(
    document
      .getElementById(editor.getAttribute("aria-activedescendant") ?? "")
      ?.getAttribute("aria-label"),
  ).toBe("more, skill — More help");
  expect(announceForeground).not.toHaveBeenCalled();
});

it("ranks the complete retained command catalog when a query broadens", async () => {
  const commands = [
    { name: "mcp", source: "extension" as const },
    { name: "model", source: "builtin" as const },
  ];
  vi.mocked(loadSessionCommands).mockResolvedValueOnce({ sessionId: "session", commands });
  const editor = await render();
  await input(editor, "/mo");
  await vi.waitFor(() => expect(document.body.textContent).toContain("/model"));
  let finish!: (value: Awaited<ReturnType<typeof loadSessionCommands>>) => void;
  vi.mocked(loadSessionCommands).mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
  await input(editor, "/m");
  expect(
    document.getElementById(editor.getAttribute("aria-activedescendant") ?? "")?.textContent,
  ).toBe("/mcp");
  await key(editor, "Tab");
  expect(editor.value).toBe("/mcp ");
  await act(async () => finish({ sessionId: "session", commands }));
});

it("updates virtual focus when a refreshed command catalog changes the first result", async () => {
  const editor = await render();
  await input(editor, "/fi");
  await vi.waitFor(() => expect(document.body.textContent).toContain("/fixture"));
  let finish!: (value: Awaited<ReturnType<typeof loadSessionCommands>>) => void;
  vi.mocked(loadSessionCommands).mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
  vi.mocked(announceForeground).mockClear();
  await input(editor, "/fix");
  const previous = editor.getAttribute("aria-activedescendant");
  await act(async () =>
    finish({
      sessionId: "session",
      commands: [
        { name: "fix", source: "extension", description: "Repair" },
        { name: "fixture", source: "extension" },
      ],
    }),
  );
  const current = editor.getAttribute("aria-activedescendant");
  expect(current).not.toBe(previous);
  expect(document.getElementById(current ?? "")?.textContent).toBe("/fix — Repair");
  expect(announceForeground).not.toHaveBeenCalled();
});

it("keeps virtual focus on the same suggestion when its index changes", async () => {
  const editor = await render();
  await input(editor, "/");
  await vi.waitFor(() => expect(document.body.textContent).toContain("/fixture"));
  await key(editor, "ArrowDown");
  const previous = editor.getAttribute("aria-activedescendant");
  const option = document.getElementById(previous ?? "");
  const changes: MutationRecord[] = [];
  const observer = new MutationObserver((records) => changes.push(...records));
  observer.observe(editor, { attributes: true, attributeFilter: ["aria-activedescendant"] });
  vi.mocked(announceForeground).mockClear();
  await input(editor, "/fi");
  observer.disconnect();
  expect(editor.getAttribute("aria-activedescendant")).toBe(previous);
  expect(document.getElementById(previous ?? "")).toBe(option);
  expect(changes).toEqual([]);
  expect(announceForeground).not.toHaveBeenCalled();
});

it("removes nonmatching suggestions and accepts a matching one during refresh", async () => {
  let finish!: (value: Awaited<ReturnType<typeof loadSessionCommands>>) => void;
  const editor = await render();
  await input(editor, "/");
  await vi.waitFor(() => expect(document.body.textContent).toContain("/tree"));
  vi.mocked(loadSessionCommands).mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
  await input(editor, "/fi");
  expect(document.body.textContent).not.toContain("/tree");
  expect(document.body.textContent).toContain("/fixture");
  await key(editor, "Tab");
  expect(editor.value).toBe("/fixture ");
  await act(async () =>
    finish({ sessionId: "session", commands: [{ name: "fixture", source: "extension" }] }),
  );
  expect(editor.getAttribute("aria-expanded")).not.toBe("true");
});

it("preserves keyboard highlighting when refreshed command results arrive", async () => {
  const commands = [
    { name: "fixture", source: "extension" as const },
    { name: "fish", source: "extension" as const },
  ];
  let finish!: (value: Awaited<ReturnType<typeof loadSessionCommands>>) => void;
  vi.mocked(loadSessionCommands).mockResolvedValueOnce({ sessionId: "session", commands });
  const editor = await render();
  await input(editor, "/f");
  await vi.waitFor(() => expect(document.body.textContent).toContain("/fish"));
  vi.mocked(loadSessionCommands).mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
  await input(editor, "/fi");
  await key(editor, "ArrowDown");
  await act(async () => finish({ sessionId: "session", commands }));
  expect(
    document.getElementById(editor.getAttribute("aria-activedescendant") ?? "")?.textContent,
  ).toBe("/fish");
  await key(editor, "Tab");
  expect(editor.value).toBe("/fish ");
});

it("accepts the highlighted suggestion after a caret-only refresh", async () => {
  const commands = [
    { name: "fixture", source: "extension" as const },
    { name: "fish", source: "extension" as const },
  ];
  let finish!: (value: Awaited<ReturnType<typeof loadSessionCommands>>) => void;
  vi.mocked(loadSessionCommands).mockResolvedValueOnce({ sessionId: "session", commands });
  const editor = await render();
  await input(editor, "/fi");
  await vi.waitFor(() => expect(document.body.textContent).toContain("/fish"));
  await key(editor, "ArrowDown");
  vi.mocked(loadSessionCommands).mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
  await act(async () => {
    editor.setSelectionRange(2, 2);
    document.dispatchEvent(new Event("selectionchange", { bubbles: true }));
  });
  expect(
    document.getElementById(editor.getAttribute("aria-activedescendant") ?? "")?.textContent,
  ).toBe("/fish");
  await key(editor, "Tab");
  expect(editor.value).toBe("/fish i");
  await act(async () => finish({ sessionId: "session", commands }));
  expect(editor.getAttribute("aria-expanded")).not.toBe("true");
});

it("removes retained suggestions when refreshed command results are empty", async () => {
  let finish!: (value: Awaited<ReturnType<typeof loadSessionCommands>>) => void;
  const editor = await render();
  await input(editor, "/fi");
  await vi.waitFor(() => expect(document.body.textContent).toContain("/fixture"));
  vi.mocked(loadSessionCommands).mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
  await input(editor, "/fix");
  await act(async () => finish({ sessionId: "session", commands: [] }));
  expect(editor.getAttribute("aria-expanded")).not.toBe("true");
  expect(document.body.textContent).not.toContain("/fixture");
  const tab = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
  await act(async () => editor.dispatchEvent(tab));
  expect(tab.defaultPrevented).toBe(false);
  expect(editor.value).toBe("/fix");
});

it("names a skill suggestion without its command prefix and inserts the full command", async () => {
  vi.mocked(loadSessionCommands).mockResolvedValue({
    sessionId: "session",
    commands: [{ name: "skill:fixture", source: "skill", description: "A skill" }],
  });
  const editor = await render();
  await input(editor, "/fi");
  await vi.waitFor(() => expect(document.body.textContent).toContain("/skill:fixture"));
  const option = document.querySelector('[role="option"]');
  expect(option?.getAttribute("aria-label")).toBe("fixture, skill — A skill");
  await key(editor, "Tab");
  expect(editor.value).toBe("/skill:fixture ");
});

it("ignores superseded and dismissed refreshes after the popup has opened", async () => {
  let finishOld!: (value: Awaited<ReturnType<typeof loadSessionCommands>>) => void;
  let finishNew!: (value: Awaited<ReturnType<typeof loadSessionCommands>>) => void;
  const editor = await render();
  await input(editor, "/fi");
  await vi.waitFor(() => expect(document.body.textContent).toContain("/fixture"));
  vi.mocked(loadSessionCommands)
    .mockReturnValueOnce(new Promise((resolve) => (finishOld = resolve)))
    .mockReturnValueOnce(new Promise((resolve) => (finishNew = resolve)));

  await input(editor, "/fix");
  await input(editor, "/not");
  await act(async () =>
    finishOld({ sessionId: "session", commands: [{ name: "fixture", source: "extension" }] }),
  );
  expect(editor.getAttribute("aria-expanded")).toBe("true");
  expect(document.body.textContent).not.toContain("/fixture");
  await key(editor, "Escape");
  await act(async () =>
    finishNew({ sessionId: "session", commands: [{ name: "notable", source: "extension" }] }),
  );
  expect(editor.getAttribute("aria-expanded")).not.toBe("true");
  expect(document.body.textContent).not.toContain("/notable");
  expect(editor.value).toBe("/not");
});

it("closes a refreshing popup and reports a completion failure", async () => {
  let fail!: (reason: Error) => void;
  const editor = await render();
  await input(editor, "/fi");
  await vi.waitFor(() => expect(document.body.textContent).toContain("/fixture"));
  vi.mocked(loadSessionCommands).mockReturnValueOnce(new Promise((_, reject) => (fail = reject)));
  await input(editor, "/fix");
  await act(async () => fail(new Error("Cannot load commands")));
  expect(editor.getAttribute("aria-expanded")).not.toBe("true");
  expect(container.textContent).toContain("Cannot load suggestions: Cannot load commands");
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(editor.value).toBe("/fix");
});

it("closes a refreshing popup if the caret changes before results arrive", async () => {
  let finish!: (value: Awaited<ReturnType<typeof loadSessionCommands>>) => void;
  const editor = await render();
  await input(editor, "/fi");
  await vi.waitFor(() => expect(document.body.textContent).toContain("/fixture"));
  vi.mocked(loadSessionCommands).mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
  await input(editor, "/fix");
  await act(async () => editor.setSelectionRange(1, 1));
  await act(async () =>
    finish({ sessionId: "session", commands: [{ name: "fixture", source: "extension" }] }),
  );
  expect(editor.getAttribute("aria-expanded")).not.toBe("true");
  expect(document.body.textContent).not.toContain("/fixture");
});

it("preserves multiline keys and repeated Escape without clearing the draft", async () => {
  const editor = await render();
  await input(editor, "/fi");
  await vi.waitFor(() => expect(document.body.textContent).toContain("/fixture"));
  for (const keyName of ["Home", "End", "Enter"]) {
    const event = new KeyboardEvent("keydown", {
      key: keyName,
      bubbles: true,
      cancelable: true,
      shiftKey: keyName === "Enter",
    });
    await act(async () => editor.dispatchEvent(event));
    expect(event.defaultPrevented).toBe(false);
    expect(editor.value).toBe("/fi");
  }
  await key(editor, "Escape");
  await key(editor, "Escape");
  expect(editor.value).toBe("/fi");
  expect(sendConversation).not.toHaveBeenCalled();
});

it("discards a pending response after changing sessions or caret", async () => {
  let finish!: (value: Awaited<ReturnType<typeof loadSessionPaths>>) => void;
  vi.mocked(loadSessionPaths).mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
  const editor = await render();
  await input(editor, "@old");
  await render("enter", { ...session, sessionId: "other" });
  editor.setSelectionRange(1, 1);
  await act(async () => finish(pathResult("old.txt")));
  expect(document.body.textContent).not.toContain("old.txt");
});

it("completes a quoted path at the caret without replacing surrounding lines", async () => {
  vi.mocked(loadSessionPaths).mockResolvedValue(pathResult("my folder/note.txt"));
  const editor = await render();
  const draft = 'before\nRead @"my folder/no" after';
  await input(editor, draft, draft.indexOf('" after'));
  await vi.waitFor(() => expect(document.body.textContent).toContain("my folder/note.txt"));
  await key(editor, "Tab");
  expect(editor.value).toBe('before\nRead @"my folder/note.txt"  after');
  expect(editor.value.slice(editor.selectionStart)).toBe(" after");
});

it("applies extension argument suggestions and supports pointer selection", async () => {
  vi.mocked(loadCommandArguments).mockResolvedValue([
    { value: "choice", label: "Choice", description: "An option" },
  ]);
  const editor = await render();
  await input(editor, "/fixture ch");
  await vi.waitFor(() => expect(document.body.textContent).toContain("An option"));
  const option = [...document.querySelectorAll('[role="option"]')].find((item) =>
    item.textContent?.includes("Choice"),
  );
  if (!(option instanceof HTMLElement)) throw new Error("Missing suggestion");
  await act(async () => option.click());
  expect(editor.value).toBe("/fixture choice");
  expect(document.activeElement).toBe(editor);
});

it("keeps Enter as newline in Ctrl+Enter mode when there are no matches", async () => {
  const editor = await render("ctrl-enter");
  await input(editor, "/not-a-match");
  await vi.waitFor(() => expect(loadSessionCommands).toHaveBeenCalled());
  const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
  await act(async () => editor.dispatchEvent(enter));
  expect(enter.defaultPrevented).toBe(false);
  expect(sendConversation).not.toHaveBeenCalled();
  await key(editor, "Enter", { ctrlKey: true });
  expect(sendConversation).toHaveBeenCalledWith({ sessionId: "session", text: "/not-a-match" });
});

it("does not accept a suggestion during IME composition", async () => {
  const editor = await render();
  await input(editor, "/fi");
  await vi.waitFor(() => expect(document.body.textContent).toContain("/fixture"));
  await act(async () =>
    editor.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true })),
  );
  await key(editor, "Enter", { isComposing: true });
  await key(editor, "q", { ctrlKey: true });
  expect(editor.value).toBe("/fi");
  expect(sendConversation).not.toHaveBeenCalled();
  await act(async () =>
    editor.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true })),
  );
  await vi.waitFor(() => expect(document.body.textContent).toContain("/fixture"));
});

it("keeps vertical movement between lines while suggestions are open", async () => {
  vi.mocked(loadSessionPaths).mockResolvedValue(pathResult("file.txt"));
  const editor = await render();
  const draft = "before\n@fi\nafter";
  await input(editor, draft, draft.indexOf("\nafter"));
  await vi.waitFor(() => expect(document.body.textContent).toContain("file.txt"));
  for (const keyName of ["ArrowUp", "ArrowDown"]) {
    const event = new KeyboardEvent("keydown", {
      key: keyName,
      bubbles: true,
      cancelable: true,
    });
    await act(async () => editor.dispatchEvent(event));
    expect(event.defaultPrevented).toBe(false);
  }
});

it("preserves wrapped-line and modified arrow navigation while suggestions are open", async () => {
  const editor = await render();
  await input(editor, "/fi");
  await vi.waitFor(() => expect(document.body.textContent).toContain("/fixture"));
  vi.mocked(hasVisualLine).mockReturnValue(true);
  for (const options of [{}, { shiftKey: true }]) {
    const event = new KeyboardEvent("keydown", {
      key: "ArrowUp",
      bubbles: true,
      cancelable: true,
      ...options,
    });
    await act(async () => editor.dispatchEvent(event));
    expect(event.defaultPrevented).toBe(false);
  }
});

it("dismisses a pending suggestion request on Escape", async () => {
  let finish!: (value: Awaited<ReturnType<typeof loadSessionPaths>>) => void;
  vi.mocked(loadSessionPaths).mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
  const editor = await render();
  await input(editor, "@old");
  await key(editor, "Escape");
  await act(async () => finish(pathResult("old.txt")));
  expect(document.body.textContent).not.toContain("old.txt");
  expect(editor.value).toBe("@old");
});

it("discards suggestions after a caret-only change", async () => {
  let finish!: (value: Awaited<ReturnType<typeof loadSessionPaths>>) => void;
  vi.mocked(loadSessionPaths).mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
  const editor = await render();
  await input(editor, "@old");
  await act(async () => editor.setSelectionRange(1, 1));
  await act(async () => finish(pathResult("old.txt")));
  expect(document.body.textContent).not.toContain("old.txt");
});

it("keeps normal Tab navigation with no matching suggestion", async () => {
  const editor = await render();
  await input(editor, "/no-match");
  await vi.waitFor(() => expect(loadSessionCommands).toHaveBeenCalled());
  const tab = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
  await act(async () => editor.dispatchEvent(tab));
  expect(tab.defaultPrevented).toBe(false);
  expect(editor.value).toBe("/no-match");
});

it("sends typed text from the Send button while a suggestion is open", async () => {
  const editor = await render();
  await input(editor, "/fi");
  await vi.waitFor(() => expect(document.body.textContent).toContain("/fixture"));
  const button = [...container.querySelectorAll("button")].find(
    (item) => item.textContent === "Send",
  );
  if (!button) throw new Error("Missing send button");
  await act(async () => button.click());
  expect(sendConversation).toHaveBeenCalledWith({ sessionId: "session", text: "/fi" });
});

it("accepts the suggestion highlighted by keyboard navigation", async () => {
  const editor = await render();
  await input(editor, "/");
  await vi.waitFor(() => expect(document.body.textContent).toContain("/fixture"));
  expect(editor.getAttribute("aria-autocomplete")).toBe("list");
  expect(
    document.getElementById(editor.getAttribute("aria-activedescendant") ?? "")?.textContent,
  ).toBe("/tree");
  const arrow = new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true });
  await act(async () => editor.dispatchEvent(arrow));
  expect(
    document.getElementById(editor.getAttribute("aria-activedescendant") ?? "")?.textContent,
  ).toBe("/fixture");
  await key(editor, "Tab");
  expect(editor.value).toBe("/fixture ");
});

it("queues a follow-up only after accepting the highlighted suggestion", async () => {
  const editor = await render("enter", { ...session, idle: false, canSend: true });
  await input(editor, "/fi");
  await vi.waitFor(() => expect(document.body.textContent).toContain("/fixture"));
  await key(editor, "q", { ctrlKey: true });
  expect(sendConversation).not.toHaveBeenCalled();
  await key(editor, "q", { ctrlKey: true });
  expect(sendConversation).toHaveBeenCalledWith({
    sessionId: "session",
    text: "/fixture ",
    mode: "followUp",
  });
});
