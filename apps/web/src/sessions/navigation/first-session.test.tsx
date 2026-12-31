// @vitest-environment happy-dom
import { act } from "react";
import { createDraftRoot as createRoot, type DraftTestRoot } from "../../test-support/draft-root";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { unavailable } from "../../test-support/unavailable";
import {
  loadConversationSelection,
  loadSessionVisits,
  openConversation,
} from "../../conversation/conversation";
import { ConversationView } from "../../conversation/conversation-view";
import { chooseWorkingDirectory } from "../../platform/platform";
import { setRemoteMode } from "../../platform/http";
import { loadQuestionRecovery } from "../../questions/question-recovery-api";
import { useNewSession } from "./new-session";

vi.mock("../../conversation/conversation", () => ({
  loadConversationSelection: vi.fn(),
  loadSessionVisits: vi.fn(),
  openConversation: vi.fn(),
  sendConversation: vi.fn(),
  stopConversation: vi.fn(),
}));
vi.mock("../../platform/platform", () => ({
  chooseWorkingDirectory: vi.fn(),
  chooseAttachments: vi.fn(),
}));
vi.mock("../../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
vi.mock("../../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
vi.mock("../../questions/question-recovery-api", () => ({
  loadQuestionRecovery: vi.fn(),
  dismissQuestionRecovery: vi.fn(),
}));
vi.mock("./session-discovery", () => ({
  renameSession: vi.fn().mockResolvedValue({ ok: true }),
  saveSessionRoots: vi.fn(),
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let root: DraftTestRoot | undefined;
let container: HTMLDivElement | undefined;

beforeEach(() => {
  vi.mocked(loadQuestionRecovery).mockResolvedValue({ records: [], unreadable: 0 });
});
afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
  setRemoteMode(false);
  vi.resetAllMocks();
  vi.restoreAllMocks();
});

function button(name: string) {
  const found = [...document.querySelectorAll("button")].find((item) => item.textContent === name);
  if (!found) throw new Error(`Missing button: ${name}`);
  return found;
}

async function click(name: string) {
  await act(async () => button(name).click());
}

it("allows entering a remote backend directory for the first session", async () => {
  setRemoteMode(true);
  const switchSession = vi.fn().mockResolvedValue(true);
  function FirstSession() {
    const newSession = useNewSession({
      selection: undefined,
      sessionId: undefined,
      isChat: false,
      canSwitch: true,
      switchSession,
    });
    return (
      <>
        <button type="button" onClick={newSession.show}>
          First session
        </button>
        {newSession.dialog}
      </>
    );
  }
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root?.render(<FirstSession />));
  await click("First session");
  const input = document.querySelector<HTMLInputElement>("#backend-working-directory")!;
  expect(unavailable(button("Start"))).toBe(true);
  await act(async () => {
    Reflect.set(HTMLInputElement.prototype, "value", "/srv/first", input);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click("Start");
  expect(switchSession).toHaveBeenCalledWith({ cwd: "/srv/first" });
});

it("opens the directory choice for a first local session with Alt+N", async () => {
  vi.mocked(loadConversationSelection).mockResolvedValue(null);
  vi.mocked(loadSessionVisits).mockResolvedValue([]);
  vi.mocked(chooseWorkingDirectory).mockResolvedValue("C:\\first");
  vi.mocked(openConversation).mockResolvedValue({ sessionId: "new" });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root?.render(<ConversationView session={null} connected />));
  const shortcut = new KeyboardEvent("keydown", {
    key: "n",
    altKey: true,
    bubbles: true,
    cancelable: true,
  });
  await act(async () => container?.dispatchEvent(shortcut));
  expect(shortcut.defaultPrevented).toBe(true);
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
    "No working directory selected.",
  );
  expect(document.activeElement).toBe(button("Browse..."));
  expect(unavailable(button("Start"))).toBe(true);
  expect(chooseWorkingDirectory).not.toHaveBeenCalled();
  const press = async (key: string) => {
    const event = new KeyboardEvent("keydown", {
      key,
      altKey: true,
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(event, "getModifierState", { value: () => false });
    await act(async () => document.activeElement?.dispatchEvent(event));
    return event;
  };
  await press("s");
  expect(openConversation).not.toHaveBeenCalled();
  expect((await press("b")).defaultPrevented).toBe(true);
  expect(unavailable(button("Start"))).toBe(false);
  expect(openConversation).not.toHaveBeenCalled();
  vi.mocked(loadConversationSelection).mockResolvedValue({
    cwd: "C:\\first",
    sessionFile: "C:\\sessions\\first.jsonl",
    persistence: "persisted",
    draft: "unsent draft",
  });
  expect((await press("s")).defaultPrevented).toBe(true);
  expect(openConversation).toHaveBeenCalledWith({ cwd: "C:\\first" });
});
