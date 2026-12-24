// @vitest-environment happy-dom
import { act, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Toolbar } from "@base-ui/react/toolbar";
import { expect, it, vi } from "vite-plus/test";
import type { SessionDiscovery } from "contracts";
import { Button } from "@/components/ui/button";
import { announceForeground } from "../../../feedback/foreground-announcement";
import { setBackendPathStyle } from "../../session-path";
import { SessionTree } from "./session-tree";

vi.mock("../../../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
vi.mock("../../../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

async function showSearch(container: HTMLElement) {
  const toggle = [...container.querySelectorAll("button")].find((button) =>
    button.textContent?.startsWith("Search"),
  );
  if (!toggle) throw new Error("Missing search toggle");
  await act(async () => toggle.click());
}

it("groups POSIX session paths without changing their case or separators", async () => {
  const cwd = "/Work";
  const path = "/Sessions/Upper.jsonl";
  const discovery: SessionDiscovery = {
    type: "session-discovery",
    directories: [
      {
        cwd,
        sessions: [
          {
            id: "one",
            path,
            cwd,
            firstMessage: "First",
            modified: "2026-01-01T00:00:00.000Z",
            messageCount: 1,
          },
        ],
        today: [path],
        yesterday: [],
        last7Days: [],
        last15Days: [],
        last30Days: [],
      },
    ],
    errors: [],
  };
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  setBackendPathStyle("posix");
  try {
    await act(async () =>
      root.render(<SessionTree discovery={discovery} canOpen canManage onOpen={vi.fn()} />),
    );
    expect(document.getElementById(`today-session-${encodeURIComponent(path)}`)).not.toBeNull();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    setBackendPathStyle("windows");
  }
});

it("uses one toolbar tab stop and retains a hidden search filter", async () => {
  const cwd = "C:\\project";
  const session = {
    id: "one",
    path: "C:\\sessions\\one.jsonl",
    cwd,
    name: "First session",
    firstMessage: "",
    modified: "2026-01-01T00:00:00.000Z",
    messageCount: 1,
  };
  const discovery: SessionDiscovery = {
    type: "session-discovery",
    directories: [
      {
        cwd,
        sessions: [
          session,
          { ...session, id: "two", path: "C:\\sessions\\two.jsonl", name: "Other" },
        ],
        today: [],
        yesterday: [],
        last7Days: [],
        last15Days: [],
        last30Days: [],
      },
    ],
    errors: [],
  };
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <SessionTree
          discovery={discovery}
          canOpen
          canManage
          onOpen={vi.fn()}
          toolbarActions={
            <>
              <Toolbar.Button render={<Button />} id="create">
                New session
              </Toolbar.Button>
              <Toolbar.Button render={<Button />} disabled>
                Unavailable
              </Toolbar.Button>
            </>
          }
        />,
      ),
    );
    const toolbar = container.querySelector<HTMLElement>(
      '[role="toolbar"][aria-label="Session actions"]',
    );
    const search = container.querySelector<HTMLInputElement>("#search-sessions")!;
    const region = container.querySelector<HTMLElement>('[role="search"]')!;
    const create = container.querySelector<HTMLButtonElement>("#create")!;
    const toggle = [...toolbar!.querySelectorAll("button")].find(
      (item) => item.textContent === "Search",
    )!;
    expect(region.hidden).toBe(true);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.getAttribute("aria-controls")).toBe(region.id);
    expect([...toolbar!.querySelectorAll("button")].filter((item) => item.tabIndex === 0)).toEqual([
      create,
    ]);
    await act(async () => {
      create.focus();
      create.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    });
    expect(document.activeElement?.textContent).toBe("Unavailable");
    expect(document.activeElement?.getAttribute("aria-disabled")).toBe("true");
    const next = new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true });
    await act(async () => void document.activeElement?.dispatchEvent(next));
    expect(document.activeElement).toBe(toggle);
    await act(async () => toggle.click());
    expect(region.hidden).toBe(false);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
    await act(async () => {
      descriptor?.set?.call(search, "first");
      search.dispatchEvent(new Event("input", { bubbles: true }));
      toggle.click();
    });
    expect(region.hidden).toBe(true);
    expect(toggle.textContent).toBe("Search (filter active)");
    expect(container.textContent).not.toContain("Other");
    await act(async () => toggle.click());
    expect(search.value).toBe("first");
    expect(container.textContent).not.toContain("Other");
    expect(toggle.getAttribute("aria-keyshortcuts")).toBe("Control+K");
    const shortcut = new KeyboardEvent("keydown", {
      key: "k",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    await act(async () => toggle.dispatchEvent(shortcut));
    expect(shortcut.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(search);
    expect(search.value).toBe("first");
    toggle.focus();
    const repeated = new KeyboardEvent("keydown", {
      key: "k",
      ctrlKey: true,
      repeat: true,
      bubbles: true,
      cancelable: true,
    });
    await act(async () => toggle.dispatchEvent(repeated));
    expect(repeated.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(toggle);
    search.focus();
    const escape = () =>
      search.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await act(async () => escape());
    expect(search.value).toBe("");
    expect(region.hidden).toBe(false);
    expect(document.activeElement).toBe(search);
    await act(async () => escape());
    expect(region.hidden).toBe(true);
    expect(document.activeElement).toBe(toggle);
    await act(async () =>
      toggle.dispatchEvent(
        new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }),
      ),
    );
    expect(region.hidden).toBe(false);
    expect(document.activeElement).toBe(search);
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    document.body.append(dialog);
    const blocked = new KeyboardEvent("keydown", {
      key: "k",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    await act(async () => dialog.dispatchEvent(blocked));
    expect(blocked.defaultPrevented).toBe(false);
    dialog.remove();
    const composingShortcut = new KeyboardEvent("keydown", {
      key: "k",
      ctrlKey: true,
      isComposing: true,
      bubbles: true,
      cancelable: true,
    });
    await act(async () => search.dispatchEvent(composingShortcut));
    expect(composingShortcut.defaultPrevented).toBe(false);
    const composing = new KeyboardEvent("keydown", {
      key: "Escape",
      isComposing: true,
      bubbles: true,
      cancelable: true,
    });
    await act(async () => search.dispatchEvent(composing));
    expect(composing.defaultPrevented).toBe(false);
    expect(region.hidden).toBe(false);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  }
});

it.each([
  ["C:\\projects\\goldfinch", "goldfinch (C:\\projects\\goldfinch)"],
  ["C:\\projects\\goldfinch\\", "goldfinch (C:\\projects\\goldfinch\\)"],
  ["\\\\server\\share\\project\\", "project (\\\\server\\share\\project\\)"],
  ["C:\\", "C:\\"],
  ["\\\\server\\share\\", "\\\\server\\share\\"],
  ["/", "/"],
])("labels directory %s without changing its identity", async (cwd, label) => {
  const session = {
    id: "one",
    path: "C:\\sessions\\one.jsonl",
    cwd,
    name: "First session",
    firstMessage: "",
    modified: "2026-01-01T00:00:00.000Z",
    messageCount: 1,
  };
  const discovery: SessionDiscovery = {
    type: "session-discovery",
    directories: [
      {
        cwd,
        sessions: [session],
        today: [],
        yesterday: [],
        last7Days: [],
        last15Days: [],
        last30Days: [],
      },
    ],
    errors: [],
  };
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(<SessionTree discovery={discovery} canOpen canManage onOpen={vi.fn()} />),
    );
    const item = document.getElementById(`cwd-${encodeURIComponent(cwd)}`);
    expect(item?.textContent?.startsWith(label)).toBe(true);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("announces unique search results, no matches, and clearing the filter", async () => {
  vi.useFakeTimers();
  const session = {
    id: "one",
    path: "C:\\sessions\\one.jsonl",
    cwd: "C:\\project",
    name: "First session",
    firstMessage: "hello",
    modified: "2026-01-01T00:00:00.000Z",
    messageCount: 1,
  };
  const discovery: SessionDiscovery = {
    type: "session-discovery",
    directories: [
      {
        cwd: session.cwd,
        sessions: [session],
        today: [session.path],
        yesterday: [],
        last7Days: [],
        last15Days: [],
        last30Days: [],
      },
    ],
    errors: [],
  };
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <StrictMode>
          <SessionTree discovery={discovery} canOpen canManage onOpen={vi.fn()} />
        </StrictMode>,
      ),
    );
    expect(container.querySelector("#sessions-title")?.tagName).toBe("H2");
    expect(container.querySelector('section[aria-labelledby="sessions-title"]')).not.toBeNull();
    await showSearch(container);
    const search = container.querySelector<HTMLInputElement>("#search-sessions")!;
    const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
    async function searchFor(value: string) {
      await act(async () => {
        descriptor?.set?.call(search, value);
        search.dispatchEvent(new Event("input", { bubbles: true }));
      });
    }
    await searchFor("fi");
    await act(async () => vi.advanceTimersByTime(300));
    await searchFor("first");
    expect(container.textContent).toContain("1 session found.");
    expect(search.hasAttribute("aria-describedby")).toBe(false);
    await act(async () => vi.advanceTimersByTime(499));
    expect(announceForeground).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTime(1));
    expect(announceForeground).toHaveBeenLastCalledWith("1 session found.");
    expect(announceForeground).toHaveBeenCalledTimes(1);
    await act(async () =>
      root.render(
        <StrictMode>
          <SessionTree
            discovery={{
              ...discovery,
              directories: [
                {
                  ...discovery.directories[0]!,
                  sessions: [session, { ...session, id: "two", path: "C:\\sessions\\two.jsonl" }],
                },
              ],
            }}
            canOpen
            canManage
            onOpen={vi.fn()}
          />
        </StrictMode>,
      ),
    );
    await act(async () => vi.advanceTimersByTime(1500));
    expect(announceForeground).toHaveBeenCalledTimes(1);
    await searchFor("absent");
    await act(async () => vi.advanceTimersByTime(500));
    expect(announceForeground).toHaveBeenLastCalledWith("No sessions match the search.");
    await searchFor("");
    await act(async () => vi.advanceTimersByTime(250));
    await searchFor(" ");
    await act(async () => vi.advanceTimersByTime(499));
    expect(announceForeground).toHaveBeenCalledTimes(2);
    await act(async () => vi.advanceTimersByTime(1));
    expect(announceForeground).toHaveBeenLastCalledWith("Search cleared. 2 sessions shown.");
    expect(announceForeground).toHaveBeenCalledTimes(3);
    await searchFor("first");
    await act(async () => vi.advanceTimersByTime(400));
    await searchFor("");
    await act(async () => vi.advanceTimersByTime(499));
    expect(announceForeground).toHaveBeenCalledTimes(3);
    await act(async () => vi.advanceTimersByTime(1));
    expect(announceForeground).toHaveBeenLastCalledWith("Search cleared. 2 sessions shown.");
    expect(announceForeground).toHaveBeenCalledTimes(4);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.clearAllMocks();
  }
});

it("filters discovered sessions and opens a matching session on Enter", async () => {
  const open = vi.fn();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const session = {
    id: "one",
    path: "C:\\sessions\\one.jsonl",
    cwd: "C:\\project",
    name: "First session",
    firstMessage: "hello",
    modified: "2026-01-01T00:00:00.000Z",
    messageCount: 1,
  };
  const discovery: SessionDiscovery = {
    type: "session-discovery",
    directories: [
      {
        cwd: session.cwd,
        sessions: [
          session,
          { ...session, id: "two", path: "C:\\sessions\\two.jsonl", name: "Second" },
        ],
        today: [],
        yesterday: [],
        last7Days: [],
        last15Days: [],
        last30Days: [],
      },
    ],
    errors: [],
  };
  try {
    await act(async () =>
      root.render(<SessionTree discovery={discovery} canOpen canManage onOpen={open} />),
    );
    await showSearch(container);
    const search = container.querySelector<HTMLInputElement>("input[type=search]");
    if (!search) throw new Error("Missing session search");
    const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
    if (!descriptor?.set) throw new Error("Missing input setter");
    await act(async () => {
      descriptor.set?.call(search, "first");
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });

    expect(container.textContent).not.toContain("Second");
    const item = [...container.querySelectorAll<HTMLElement>("[role=treeitem]")].find(
      (element) => element.id === `session-${encodeURIComponent(session.path)}`,
    );
    if (!item) throw new Error("Missing matching session");
    await act(async () =>
      item.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
    );
    expect(open).toHaveBeenCalledWith(session.cwd, session.path);
    open.mockClear();
    await act(async () =>
      root.render(
        <SessionTree
          discovery={discovery}
          canOpen={false}
          canManage
          onOpen={open}
          background={[
            {
              sessionId: session.id,
              sessionFile: session.path,
              cwd: session.cwd,
              status: "ready",
              idle: false,
              waiting: true,
              inputs: [{ id: "request", sessionId: session.id, method: "input", title: "Input" }],
              diagnostics: [],
            },
          ]}
        />,
      ),
    );
    expect(item.getAttribute("aria-disabled")).toBe("true");
    expect(item.textContent).toContain("waiting for input");
    await act(async () =>
      item.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
    );
    expect(open).not.toHaveBeenCalled();
    expect(announceForeground).toHaveBeenLastCalledWith("Sessions cannot be opened right now.");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("shows activity groups alongside All and opens a session from an activity group", async () => {
  const cwd = "C:\\project";
  const sessions = ["today", "yesterday", "week", "fortnight", "month", "older"].map((id) => ({
    id,
    path: `C:\\sessions\\${id}.jsonl`,
    cwd,
    name: id,
    firstMessage: "",
    modified: "2026-01-01T00:00:00.000Z",
    messageCount: 1,
  }));
  const paths = sessions.map((session) => session.path);
  const discovery: SessionDiscovery = {
    type: "session-discovery",
    directories: [
      {
        cwd,
        sessions,
        today: [paths[0]],
        yesterday: [paths[1]],
        last7Days: [paths[2]],
        last15Days: [paths[3]],
        last30Days: [paths[4]],
      },
    ],
    errors: [],
  };
  const open = vi.fn();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(<SessionTree discovery={discovery} canOpen canManage onOpen={open} />),
    );
    const groups = [
      ["today", "Today", paths[0]],
      ["yesterday", "Yesterday", paths[1]],
      ["last7Days", "Last 7 days", paths[2]],
      ["last15Days", "Last 15 days", paths[3]],
      ["last30Days", "Last 30 days", paths[4]],
    ] as const;
    for (const [id, label, path] of groups) {
      const group = document.getElementById(`${id}-${encodeURIComponent(cwd)}`);
      expect(group?.textContent).toContain(label);
      expect(
        group?.querySelector(`[id="${id}-session-${encodeURIComponent(path)}"]`),
      ).not.toBeNull();
    }
    const all = document.getElementById(`all-${encodeURIComponent(cwd)}`);
    expect(all?.querySelectorAll('[role="treeitem"]')).toHaveLength(6);
    const today = document.getElementById(`today-session-${encodeURIComponent(paths[0])}`);
    if (!today) throw new Error("Missing today session");
    await act(async () =>
      today.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
    );
    expect(open).toHaveBeenCalledWith(cwd, paths[0]);
    await act(async () => {
      today.focus();
      today.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true }));
    });

    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Delete today?");
    const ids = [...container.querySelectorAll<HTMLElement>("[role=treeitem]")].map(
      (item) => item.id,
    );
    expect(new Set(ids).size).toBe(ids.length);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("shows at most ten recent sessions in visit order rather than activity order", async () => {
  const cwd = "C:\\project";
  const sessions = Array.from({ length: 12 }, (_, index) => ({
    id: `${index}`,
    path: `C:\\sessions\\${index}.jsonl`,
    cwd,
    name: `Session ${index}`,
    firstMessage: "",
    modified: "2026-01-01T00:00:00.000Z",
    messageCount: 1,
  }));
  const discovery: SessionDiscovery = {
    type: "session-discovery",
    directories: [
      {
        cwd,
        sessions,
        today: sessions.map((session) => session.path),
        yesterday: [],
        last7Days: [],
        last15Days: [],
        last30Days: [],
      },
    ],
    errors: [],
  };
  const reversed = [...sessions].reverse();
  const visits = reversed.map((session) => ({ cwd, sessionFile: session.path }));
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <SessionTree discovery={discovery} visits={visits} canOpen canManage onOpen={vi.fn()} />,
      ),
    );
    await showSearch(container);
    const recent = document.getElementById(`recent-${encodeURIComponent(cwd)}`);
    expect(
      [...recent!.querySelectorAll<HTMLElement>('[role="treeitem"]')].map((item) => item.id),
    ).toEqual(
      reversed.slice(0, 10).map((session) => `recent-session-${encodeURIComponent(session.path)}`),
    );
    const search = container.querySelector<HTMLInputElement>("input[type=search]")!;
    const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
    await act(async () => {
      descriptor?.set?.call(search, "Session 0");
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(document.getElementById(`recent-${encodeURIComponent(cwd)}`)).toBeNull();
    expect(
      document.getElementById(`session-${encodeURIComponent(sessions[0].path)}`),
    ).not.toBeNull();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
