// @vitest-environment happy-dom
import { act } from "react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import type { SessionDiscovery } from "contracts";
import { createDraftRoot, type DraftTestRoot } from "../test-support/draft-root";
import { openNewWorkspaceSession } from "../test-support/new-session";
import { ConversationView } from "./conversation-view";
import { ConversationTabs } from "./conversation-tabs";
import { announceForeground } from "../feedback/foreground-announcement";
import { toastForeground } from "../feedback/foreground-toast";
import { setRemoteController, setRemoteMode } from "../platform/http";
import { useGlobalShortcuts } from "../sessions/session-shortcuts";
import { createRoot } from "react-dom/client";
import {
  loadConversationSelection,
  loadSessionVisits,
  openConversation,
  stopConversation,
} from "./conversation";

vi.mock("./conversation", () => ({
  loadConversationSelection: vi.fn(),
  loadSessionVisits: vi.fn(),
  openConversation: vi.fn(),
  sendConversation: vi.fn(),
  stopConversation: vi.fn(),
}));
vi.mock("../platform/platform", () => ({ chooseWorkingDirectory: vi.fn() }));
vi.mock("../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
vi.mock("../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const cwd = "C:\\project";
const paths = ["C:\\sessions\\1.jsonl", "C:\\sessions\\2.jsonl"];
const selection = {
  cwd,
  sessionFile: paths[0]!,
  persistence: "persisted" as const,
  draft: "draft",
};
const session = {
  sessionId: "1",
  sessionFile: selection.sessionFile,
  cwd,
  status: "ready" as const,
  idle: true,
  inputs: [],
  diagnostics: [],
  entries: [],
};
const discovery: SessionDiscovery = {
  type: "session-discovery",
  directories: [
    {
      cwd,
      sessions: paths.map((path, index) => ({
        id: `${index + 1}`,
        path,
        cwd,
        name: `Session ${index + 1}`,
        firstMessage: "",
        modified: "2026-01-01T00:00:00.000Z",
        messageCount: 1,
      })),
      today: [],
      yesterday: [],
      last7Days: [],
      last15Days: [],
      last30Days: [],
    },
  ],
  errors: [],
};
let root: DraftTestRoot | undefined;
let container: HTMLDivElement | undefined;

afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
  setRemoteMode(false);
  vi.resetAllMocks();
});

it("closes the active tab by selecting its neighbor without stopping either session", async () => {
  vi.mocked(loadConversationSelection).mockResolvedValue(selection);
  vi.mocked(loadSessionVisits).mockResolvedValue([]);
  vi.mocked(openConversation).mockResolvedValue({ sessionId: "other" });
  container = document.body.appendChild(document.createElement("div"));
  root = createDraftRoot(container, [selection]);
  const render = (activeSession = session) =>
    root?.render(<ConversationView session={activeSession} connected discovery={discovery} />);
  await act(async () => render());
  await act(async () =>
    container!.querySelector<HTMLButtonElement>("#sessions-disclosure")!.click(),
  );
  const item = document.getElementById(`session-${encodeURIComponent(paths[1]!)}`)!;
  await act(async () =>
    item.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })),
  );
  const openNewTab = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
    (candidate) => candidate.textContent?.startsWith("Open in new tab"),
  )!;
  vi.mocked(loadConversationSelection).mockResolvedValue({ ...selection, sessionFile: paths[1]! });
  await act(async () => openNewTab.click());
  await act(async () => render({ ...session, sessionId: "2", sessionFile: paths[1]! }));
  vi.mocked(openConversation).mockClear();
  vi.mocked(loadConversationSelection).mockResolvedValue(selection);
  const activeTab = container!.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')!;
  await act(async () =>
    activeTab.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true })),
  );
  expect(openConversation).toHaveBeenCalledWith({ cwd, sessionFile: paths[0] });
  expect(stopConversation).not.toHaveBeenCalled();
  const tabs = container!.querySelectorAll('[role="tab"]');
  expect(tabs).toHaveLength(1);
  expect(tabs[0]?.textContent).toBe("Session 1");
  expect(tabs[0]?.getAttribute("aria-selected")).toBe("true");
  expect(document.activeElement).toBe(tabs[0]);
  expect(announceForeground).toHaveBeenCalledWith("Closed Session 2 tab.");
});

it("closes a working final tab without stopping its session or losing its draft", async () => {
  vi.mocked(loadConversationSelection).mockResolvedValue(selection);
  vi.mocked(loadSessionVisits).mockResolvedValue([]);
  vi.mocked(openConversation).mockResolvedValue({ sessionId: "1" });
  container = document.body.appendChild(document.createElement("div"));
  root = createDraftRoot(container, [selection]);
  const onEmptyChange = vi.fn();
  await act(async () =>
    root?.render(
      <ConversationView
        session={{ ...session, idle: false }}
        connected
        discovery={discovery}
        onEmptyChange={onEmptyChange}
      />,
    ),
  );
  expect(onEmptyChange).toHaveBeenLastCalledWith(false);
  const tab = container!.querySelector<HTMLElement>('[role="tab"]')!;
  await act(async () =>
    tab.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true })),
  );
  expect(onEmptyChange).toHaveBeenLastCalledWith(true);
  expect(container!.querySelector('[role="tab"]')).toBeNull();
  expect(stopConversation).not.toHaveBeenCalled();
  expect(root.store.load(selection.sessionFile)?.draft).toBe("draft");
  expect(announceForeground).toHaveBeenCalledWith("Closed Session 1 tab.");
});

it("keeps an empty view and preserves the workspace path after a failed switch", async () => {
  setRemoteMode(true);
  setRemoteController("controller");
  vi.mocked(loadConversationSelection).mockResolvedValue(selection);
  vi.mocked(loadSessionVisits).mockResolvedValue([]);
  vi.mocked(openConversation).mockRejectedValue(new Error("Cannot open workspace"));
  container = document.body.appendChild(document.createElement("div"));
  root = createDraftRoot(container, [selection]);
  const onEmptyChange = vi.fn();
  await act(async () =>
    root?.render(
      <ConversationView
        session={session}
        connected
        discovery={discovery}
        onEmptyChange={onEmptyChange}
      />,
    ),
  );
  const tab = container.querySelector<HTMLElement>('[role="tab"]')!;
  await act(async () =>
    tab.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true })),
  );
  await openNewWorkspaceSession(container);
  const input = document.querySelector<HTMLInputElement>("#backend-working-directory")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
      input,
      "/incorrect/path",
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const start = [...document.querySelectorAll("button")].find(
    (item) => item.textContent === "Start",
  )!;
  await act(async () => start.click());
  expect(openConversation).toHaveBeenCalledWith({ cwd: "/incorrect/path" });
  expect(toastForeground).toHaveBeenCalledWith("Cannot open workspace", "error");
  expect(onEmptyChange).toHaveBeenLastCalledWith(true);
  expect(container.querySelector('[role="tab"]')).toBeNull();
  expect(container.querySelector("#conversation-draft")).toBeNull();

  await openNewWorkspaceSession(container);
  expect(document.querySelector<HTMLInputElement>("#backend-working-directory")?.value).toBe(
    "/incorrect/path",
  );
});

it("keeps the active tab and does not announce closure if switching fails", async () => {
  vi.mocked(loadConversationSelection).mockResolvedValue(selection);
  vi.mocked(loadSessionVisits).mockResolvedValue([]);
  vi.mocked(openConversation).mockResolvedValue({ sessionId: "other" });
  container = document.body.appendChild(document.createElement("div"));
  root = createDraftRoot(container, [selection]);
  const render = (activeSession = session) =>
    root?.render(<ConversationView session={activeSession} connected discovery={discovery} />);
  await act(async () => render());
  await act(async () =>
    container!.querySelector<HTMLButtonElement>("#sessions-disclosure")!.click(),
  );
  const item = document.getElementById(`session-${encodeURIComponent(paths[1]!)}`)!;
  await act(async () =>
    item.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })),
  );
  const openNewTab = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
    (candidate) => candidate.textContent?.startsWith("Open in new tab"),
  )!;
  vi.mocked(loadConversationSelection).mockResolvedValue({ ...selection, sessionFile: paths[1]! });
  await act(async () => openNewTab.click());
  await act(async () => render({ ...session, sessionId: "2", sessionFile: paths[1]! }));
  vi.mocked(announceForeground).mockClear();
  vi.mocked(openConversation).mockRejectedValue(new Error("Switch failed"));
  const activeTab = container!.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')!;
  await act(async () =>
    activeTab.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true })),
  );
  expect(container!.querySelectorAll('[role="tab"]')).toHaveLength(2);
  expect(announceForeground).not.toHaveBeenCalledWith("Closed Session 2 tab.");
});

it("offers context actions on the targeted tab without an extra focus stop", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const view = createRoot(host);
  const close = vi.fn();
  try {
    await act(async () =>
      view.render(
        <ConversationTabs
          tabs={paths.map((sessionFile) => ({ cwd, sessionFile }))}
          selection={selection}
          discovery={discovery}
          canSwitch
          onActivate={() => {}}
          onClose={close}
        >
          Content
        </ConversationTabs>,
      ),
    );
    const tabs = host.querySelectorAll<HTMLElement>('[role="tab"]');
    expect(tabs[1]?.getAttribute("aria-haspopup")).toBe("menu");
    expect(host.querySelector('[aria-label^="Close Session"]')).toBeNull();
    await act(async () => {
      tabs[1]!.focus();
      tabs[1]!.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "F10",
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });

    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((entry) =>
      entry.textContent?.startsWith("Close tab"),
    )!;
    expect(item).toBeDefined();
    await act(async () => item.click());
    await vi.waitFor(() => expect(close).toHaveBeenCalledWith({ cwd, sessionFile: paths[1] }));
  } finally {
    await act(async () => view.unmount());
    host.remove();
  }
});

it("focuses the selected tab instead of the last-focused inactive tab with Alt+;", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const view = createRoot(host);
  const activate = vi.fn();
  function TabsWithShortcut() {
    useGlobalShortcuts(true);
    return (
      <ConversationTabs
        tabs={paths.map((sessionFile) => ({ cwd, sessionFile }))}
        selection={selection}
        discovery={discovery}
        canSwitch
        onActivate={activate}
        onClose={() => {}}
      >
        Content
      </ConversationTabs>
    );
  }
  try {
    await act(async () => view.render(<TabsWithShortcut />));
    const [active, inactive] = host.querySelectorAll<HTMLElement>('[role="tab"]');
    await act(async () => {
      inactive!.focus();
      inactive!.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: ";",
          code: "Semicolon",
          altKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(document.activeElement).toBe(active);
    expect(active?.getAttribute("aria-selected")).toBe("true");
    expect(activate).not.toHaveBeenCalled();
  } finally {
    await act(async () => view.unmount());
    host.remove();
  }
});

it("opens the context menu on an inactive tab without activating it", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const view = createRoot(host);
  const activate = vi.fn();
  const close = vi.fn();
  try {
    await act(async () =>
      view.render(
        <ConversationTabs
          tabs={paths.map((sessionFile) => ({ cwd, sessionFile }))}
          selection={selection}
          discovery={discovery}
          canSwitch
          onActivate={activate}
          onClose={close}
        >
          Content
        </ConversationTabs>,
      ),
    );
    const inactive = host.querySelectorAll<HTMLElement>('[role="tab"]')[1]!;
    await act(async () =>
      inactive.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })),
    );
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((entry) =>
      entry.textContent?.startsWith("Close tab"),
    )!;
    expect(item).toBeDefined();
    await act(async () => item.click());
    await vi.waitFor(() => expect(close).toHaveBeenCalledWith({ cwd, sessionFile: paths[1] }));
    expect(activate).not.toHaveBeenCalled();
  } finally {
    await act(async () => view.unmount());
    host.remove();
  }
});

it("replaces the active tab when a different session is opened from the tree", async () => {
  vi.mocked(loadConversationSelection).mockResolvedValue(selection);
  vi.mocked(loadSessionVisits).mockResolvedValue([]);
  vi.mocked(openConversation).mockResolvedValue({ sessionId: "2" });
  container = document.body.appendChild(document.createElement("div"));
  root = createDraftRoot(container, [selection]);
  await act(async () =>
    root?.render(<ConversationView session={session} connected discovery={discovery} />),
  );
  await act(async () =>
    container!.querySelector<HTMLButtonElement>("#sessions-disclosure")!.click(),
  );
  const item = document.getElementById(`session-${encodeURIComponent(paths[1]!)}`)!;
  vi.mocked(loadConversationSelection).mockResolvedValue({ ...selection, sessionFile: paths[1]! });
  await act(async () => {
    item.focus();
    item.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  expect(openConversation).toHaveBeenCalledWith({ cwd, sessionFile: paths[1] });
  const tabs = container!.querySelectorAll('[role="tab"]');
  expect(tabs).toHaveLength(1);
  expect(tabs[0]?.textContent).toBe("Session 2");
});

it("keeps remaining tabs keyboard reachable when the active session is removed", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const view = createRoot(host);
  try {
    await act(async () =>
      view.render(
        <ConversationTabs
          tabs={[{ cwd, sessionFile: paths[1]! }]}
          selection={null}
          discovery={discovery}
          canSwitch
          onActivate={() => {}}
          onClose={() => {}}
        >
          Empty
        </ConversationTabs>,
      ),
    );
    expect(host.querySelector<HTMLElement>('[role="tab"]')?.tabIndex).toBe(0);
  } finally {
    await act(async () => view.unmount());
    host.remove();
  }
});
