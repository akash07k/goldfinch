// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import type { SessionDiscovery } from "contracts";
import { SessionTree } from "./session-tree";

vi.mock("../../../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
vi.mock("../../../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const cwd = "C:\\project";
const sessions = Array.from({ length: 101 }, (_, index) => ({
  id: String(index),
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
    { cwd, sessions, today: [], yesterday: [], last7Days: [], last15Days: [], last30Days: [] },
  ],
  errors: [],
};

async function search(value: string) {
  const input = document.querySelector<HTMLInputElement>("#search-sessions")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("shows long groups a page at a time and focuses the first newly shown session", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(<SessionTree discovery={discovery} canOpen canManage onOpen={vi.fn()} />),
    );
    const last = `session-${encodeURIComponent(sessions[100]!.path)}`;
    expect(document.getElementById(last)).toBeNull();
    const more = document.getElementById(`more-all-${encodeURIComponent(cwd)}`)!;
    expect(more.textContent).toContain("Show more (1 not shown)");
    await act(async () => {
      more.focus();
      more.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(document.activeElement?.id).toBe(last);
    expect(document.getElementById(more.id)).toBeNull();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("keeps collapsed nodes closed while browsing but opens them to show search results", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(<SessionTree discovery={discovery} canOpen canManage onOpen={vi.fn()} />),
    );
    const directory = () => document.getElementById(`cwd-${encodeURIComponent(cwd)}`)!;
    const match = `session-${encodeURIComponent(sessions[42]!.path)}`;
    await act(async () => {
      directory().focus();
      directory().dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true }),
      );
    });
    expect(directory().getAttribute("aria-expanded")).toBe("false");
    await search("Session 42");
    expect(directory().getAttribute("aria-expanded")).toBe("true");
    expect(document.getElementById(match)).not.toBeNull();
    await search("no such session");
    expect(document.querySelector('[role="treeitem"]')).toBeNull();
    await search("");
    expect(directory().getAttribute("aria-expanded")).toBe("false");
    expect(document.querySelectorAll('[role="treeitem"][tabindex="0"]')).toHaveLength(1);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("keeps focus when a rename removes the focused row from the search results", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    const tree = (value: SessionDiscovery) => (
      <SessionTree discovery={value} canOpen canManage onOpen={vi.fn()} />
    );
    await act(async () => root.render(tree(discovery)));
    await act(async () =>
      [...container.querySelectorAll("button")]
        .find((button) => button.textContent === "Search")!
        .click(),
    );
    await search("Session 42");
    const row = document.getElementById(`session-${encodeURIComponent(sessions[42]!.path)}`)!;
    await act(async () => row.focus());
    const renamed = sessions.map((session, index) =>
      index === 42 ? { ...session, name: "Renamed" } : session,
    );
    await act(async () =>
      root.render(
        tree({
          ...discovery,
          directories: [{ ...discovery.directories[0]!, sessions: renamed }],
        }),
      ),
    );
    expect(row.isConnected).toBe(false);
    expect(document.activeElement?.id).toBe("search-sessions");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("moves to Show more when a new session pushes the focused row out", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    const tree = (value: SessionDiscovery) => (
      <SessionTree discovery={value} canOpen canManage onOpen={vi.fn()} />
    );
    await act(async () => root.render(tree(discovery)));
    const row = document.getElementById(`session-${encodeURIComponent(sessions[99]!.path)}`)!;
    await act(async () => row.focus());
    const newest = {
      ...sessions[0]!,
      id: "new",
      path: "C:\\sessions\\new.jsonl",
      modified: "2026-02-01T00:00:00.000Z",
    };
    await act(async () =>
      root.render(
        tree({
          ...discovery,
          directories: [{ ...discovery.directories[0]!, sessions: [newest, ...sessions] }],
        }),
      ),
    );
    expect(row.isConnected).toBe(false);
    expect(document.activeElement?.id).toBe(`more-all-${encodeURIComponent(cwd)}`);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("focuses a visible row when every newly shown session is in a collapsed thread", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  // Two children of one session, the second past the first page.
  const threaded = sessions.map((session, index) =>
    index > 98 ? { ...session, parentSessionPath: sessions[98]!.path } : session,
  );
  try {
    await act(async () =>
      root.render(
        <SessionTree
          discovery={{
            ...discovery,
            directories: [{ ...discovery.directories[0]!, sessions: threaded }],
          }}
          canOpen
          canManage
          onOpen={vi.fn()}
        />,
      ),
    );
    const press = async (target: HTMLElement, key: string) =>
      act(async () => {
        target.focus();
        target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
      });
    const parent = document.getElementById(`session-${encodeURIComponent(sessions[98]!.path)}`)!;
    await press(parent, "ArrowLeft");
    expect(parent.getAttribute("aria-expanded")).toBe("false");
    await press(document.getElementById(`more-all-${encodeURIComponent(cwd)}`)!, "Enter");
    expect(document.activeElement).toBe(parent);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
