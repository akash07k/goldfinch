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

