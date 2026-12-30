// @vitest-environment happy-dom
import { act } from "react";
import { createDraftRoot as createRoot, type DraftTestRoot } from "../../test-support/draft-root";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { ConversationState, SessionDiscovery } from "contracts";
import {
  loadConversationSelection,
  loadSessionHistory,
  loadSessionVisits,
  openConversation,
} from "../../conversation/conversation";
import { ConversationView } from "../../conversation/conversation-view";
import { announceForeground } from "../../feedback/foreground-announcement";

vi.mock("../../conversation/conversation", () => ({
  acknowledgeQueueRecall: vi.fn(),
  loadConversationSelection: vi.fn(),
  loadSessionHistory: vi.fn(),
  loadSessionVisits: vi.fn(),
  navigateSessionHistory: vi.fn(),
  openConversation: vi.fn(),
  recallConversationQueues: vi.fn(),
  sendConversation: vi.fn(),
  stopConversation: vi.fn(),
  stopConversationForHistory: vi.fn(),
}));
vi.mock("../../platform/platform", () => ({ chooseWorkingDirectory: vi.fn() }));
vi.mock("../../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
vi.mock("../../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const cwd = "C:\\project";
const sessions = ["first", "second"].map((id) => ({
  id,
  path: `C:\\sessions\\${id}.jsonl`,
  cwd,
  name: id,
  firstMessage: "",
  modified: "2026-01-01T00:00:00.000Z",
  messageCount: 1,
}));
const discovery: SessionDiscovery = {
  type: "session-discovery",
  directories: [
    { cwd, sessions, today: [], yesterday: [], last7Days: [], last15Days: [], last30Days: [] },
  ],
  errors: [],
};
const selection = (index: number) => ({
  cwd,
  sessionFile: sessions[index]!.path,
  persistence: "persisted" as const,
  draft: index === 0 ? "first draft" : "second draft",
});
const session = (index: number): NonNullable<ConversationState["session"]> => ({
  sessionId: sessions[index]!.id,
  sessionFile: sessions[index]!.path,
  cwd,
  status: "ready",
  idle: true,
  activity: "idle",
  inputs: [],
  diagnostics: [],
  entries: [],
  recalls: [],
});
let root: DraftTestRoot | undefined;
let container: HTMLDivElement | undefined;

async function render(current = session(0)) {
  if (!container) {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container, [selection(0), selection(1)]);
  }
  await act(async () =>
    root?.render(<ConversationView session={current} connected discovery={discovery} />),
  );
}

async function openMenu(index: number) {
  const disclosure = container?.querySelector<HTMLButtonElement>("#sessions-disclosure");
  if (disclosure?.getAttribute("aria-expanded") === "false") {
    await act(async () => disclosure.click());
  }
  const item = document.getElementById(`session-${encodeURIComponent(sessions[index]!.path)}`);
  if (!item) throw new Error("Missing session tree item");
  await act(async () => {
    item.focus();
    item.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  });
  const menu = document.querySelector<HTMLElement>('[role="menu"]');
  if (!menu) throw new Error("Missing session menu");
  return menu;
}

async function chooseHistory(index: number) {
  const menu = await openMenu(index);
  const item = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((candidate) =>
    candidate.textContent?.startsWith("Session history"),
  );
  if (!item) throw new Error("Missing history action");
  await act(async () => item.click());
}

beforeEach(() => {
  vi.mocked(loadConversationSelection).mockResolvedValue(selection(0));
  vi.mocked(loadSessionVisits).mockResolvedValue([]);
  vi.mocked(loadSessionHistory).mockImplementation(async (sessionId) => ({
    sessionId,
    leafId: null,
    latestUserMessageId: null,
    entries: [],
  }));
});

afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
  vi.resetAllMocks();
});

it("opens the selected session's history without switching it", async () => {
  await render();
  await chooseHistory(0);
  expect(openConversation).not.toHaveBeenCalled();
  expect(loadSessionHistory).toHaveBeenCalledWith("first");
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Session history");
  const close = [...document.querySelectorAll("button")].find(
    (item) => item.textContent === "Close",
  );
  await act(async () => close?.click());
  expect(container?.contains(document.activeElement)).toBe(true);
});

it("waits for the requested session switch before opening its history", async () => {
  await render();
  let finish!: (value: { sessionId: string }) => void;
  vi.mocked(openConversation).mockReturnValue(new Promise((resolve) => (finish = resolve)));
  vi.mocked(loadConversationSelection).mockResolvedValue(selection(1));
  await chooseHistory(1);
  expect(openConversation).toHaveBeenCalledWith({ cwd, sessionFile: sessions[1]!.path });
  expect(loadSessionHistory).not.toHaveBeenCalled();
  await act(async () => finish({ sessionId: "second" }));
  expect(loadSessionHistory).not.toHaveBeenCalled();
  await render(session(1));
  expect(loadSessionHistory).toHaveBeenCalledWith("second");
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Session history");
  expect(container?.querySelector("textarea")?.value).toBe("second draft");
  const close = [...document.querySelectorAll("button")].find(
    (item) => item.textContent === "Close",
  );
  await act(async () => close?.click());
  expect(container?.contains(document.activeElement)).toBe(true);
});

it("does not open history if the requested session was not selected", async () => {
  await render();
  vi.mocked(openConversation).mockResolvedValue({ sessionId: "second" });
  vi.mocked(loadConversationSelection).mockResolvedValue(selection(0));
  await chooseHistory(1);
  expect(loadSessionHistory).not.toHaveBeenCalled();
  expect(container?.textContent).toContain("history was not opened");
});

it.each(["directory", "session"] as const)(
  "dismisses the %s context menu only on an unhandled bare Escape",
  async (kind) => {
    await render();
    const id =
      kind === "directory"
        ? `cwd-${encodeURIComponent(cwd)}`
        : `session-${encodeURIComponent(sessions[0]!.path)}`;
    const item = document.getElementById(id);
    if (!item) throw new Error(`Missing ${kind} tree item`);
    await act(async () => {
      item.focus();
      item.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    });
    const menu = document.querySelector<HTMLElement>('[role="menu"]');
    if (!menu) throw new Error(`Missing ${kind} menu`);
    const target = menu.querySelector<HTMLElement>('[role="menuitem"]');
    if (!target) throw new Error("Missing menu item");
    const escape = async (options: KeyboardEventInit = {}, handled = false) => {
      const event = new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
        ...options,
      });
      if (handled) event.preventDefault();
      await act(async () => target.dispatchEvent(event));
      return event;
    };
    for (const options of [
      { altKey: true },
      { ctrlKey: true },
      { metaKey: true },
      { isComposing: true },
      { keyCode: 229 },
    ]) {
      expect((await escape(options)).defaultPrevented).toBe(false);
      expect(document.querySelector('[role="menu"]')).toBeTruthy();
    }
    expect((await escape({ shiftKey: true })).defaultPrevented).toBe(true);
    expect(announceForeground).toHaveBeenCalledWith("Nothing to stop.");
    expect(document.querySelector('[role="menu"]')).toBeTruthy();
    await escape({}, true);
    expect(document.querySelector('[role="menu"]')).toBeTruthy();
    await escape();
    expect(document.querySelector('[role="menu"]')).toBeNull();
  },
);
