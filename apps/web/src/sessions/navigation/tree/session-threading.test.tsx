// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import type { SessionDiscovery } from "contracts";
import { SessionTree } from "./session-tree";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("does not open a parent menu for a disabled child session", async () => {
  const cwd = "C:\\project";
  const parent = {
    id: "parent",
    path: "C:\\sessions\\parent.jsonl",
    cwd,
    name: "Parent",
    firstMessage: "",
    modified: "2026-01-01",
    messageCount: 1,
  };
  const child = {
    ...parent,
    id: "child",
    path: "C:\\sessions\\child.jsonl",
    name: "Child",
    parentSessionPath: parent.path,
  };
  const discovery: SessionDiscovery = {
    type: "session-discovery",
    directories: [
      {
        cwd,
        sessions: [parent, child],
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
          background={[
            {
              sessionId: child.id,
              cwd,
              sessionFile: child.path,
              status: "starting",
              idle: false,
              waiting: false,
              inputs: [],
              diagnostics: [],
            },
          ]}
          canOpen
          canManage
          onOpen={vi.fn()}
        />,
      ),
    );
    const childItem = document.getElementById(`session-${encodeURIComponent(child.path)}`)!;
    expect(childItem.getAttribute("aria-disabled")).toBe("true");
    await act(async () => {
      childItem.focus();
      childItem.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    });
    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect(document.activeElement).toBe(childItem);
    await act(async () =>
      root.render(<SessionTree discovery={discovery} canOpen canManage onOpen={vi.fn()} />),
    );
    await act(async () =>
      childItem.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })),
    );
    expect(document.querySelector('[role="menu"]')?.getAttribute("aria-label")).toBe(
      "Actions for Child",
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("threads Pi sessions, exposes their paths on request, and keeps filtered children usable", async () => {
  const cwd = "C:\\project";
  const base = {
    cwd,
    name: "Shared title",
    firstMessage: "First message",
    modified: "2026-01-01T12:00:00.000Z",
    messageCount: 1,
  };
  const parent = { ...base, id: "parent", path: "C:\\sessions\\parent.jsonl" };
  const child = {
    ...base,
    id: "child",
    path: "C:\\sessions\\child.jsonl",
    parentSessionPath: "c:\\SESSIONS\\parent.jsonl",
    modified: "2026-01-01T12:02:00.000Z",
    messageCount: 2,
  };
  const other = {
    ...base,
    id: "other",
    path: "C:\\sessions\\other.jsonl",
    modified: "2026-01-01T12:01:00.000Z",
  };
  const copy = { ...child, id: "copy", path: "C:\\sessions\\copy.jsonl" };
  const outside = {
    ...child,
    cwd: "C:\\other-project",
    id: "outside",
    path: "C:\\sessions\\outside.jsonl",
  };
  const discovery: SessionDiscovery = {
    type: "session-discovery",
    directories: [
      {
        cwd,
        sessions: [child, copy, other, parent],
        today: [child.path, copy.path, parent.path],
        yesterday: [],
        last7Days: [],
        last15Days: [],
        last30Days: [],
      },
      {
        cwd: outside.cwd,
        sessions: [outside],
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
  const open = vi.fn();
  vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-01-01T12:03:00.000Z"));
  const item = (path: string) => document.getElementById(`session-${encodeURIComponent(path)}`)!;
  const label = (element: HTMLElement) =>
    document.getElementById(element.getAttribute("aria-labelledby")!.split(" ")[0]!)!.textContent!;
  try {
    await act(async () =>
      root.render(<SessionTree discovery={discovery} canOpen canManage onOpen={open} />),
    );
    expect(item(parent.path).contains(item(child.path))).toBe(true);
    expect(item(child.path).getAttribute("aria-level")).toBe("4");
    expect(item(outside.path).getAttribute("aria-level")).toBe("3");
    expect(item(parent.path).contains(item(outside.path))).toBe(false);
    expect(
      item(parent.path).compareDocumentPosition(item(other.path)) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(label(item(child.path))).toContain("2 messages");
    expect(label(item(child.path))).toContain("1 minute ago");
    expect(label(item(child.path))).toBe(label(item(copy.path)));
    expect(label(item(child.path))).not.toContain(child.path);
    const todayParent = document.getElementById(
      `today-session-${encodeURIComponent(parent.path)}`,
    )!;
    expect(todayParent.getAttribute("aria-expanded")).toBeNull();
    expect(label(todayParent)).toContain("Shared title");
    expect(label(todayParent)).not.toContain("last active");
    expect(label(todayParent)).not.toContain("messages");
    expect(label(item(parent.path))).toContain("last active");
    const pathToggle = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent === "Show session paths",
    )!;
    expect(pathToggle.getAttribute("aria-pressed")).toBe("false");
    await act(async () => pathToggle.click());
    expect(pathToggle.getAttribute("aria-pressed")).toBe("true");
    expect(label(item(child.path))).toContain(child.path);
    expect(label(item(copy.path))).toContain(copy.path);
    expect(label(todayParent)).toContain(parent.path);
    await act(async () => pathToggle.click());
    expect(pathToggle.getAttribute("aria-pressed")).toBe("false");
    expect(label(item(child.path))).not.toContain(child.path);
    await act(async () => {
      item(parent.path).focus();
      item(parent.path).dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }),
      );
    });
    expect(item(parent.path).getAttribute("aria-expanded")).toBe("false");
    await act(async () =>
      item(parent.path).dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
      ),
    );
    expect(item(parent.path).getAttribute("aria-expanded")).toBe("true");
    await act(async () =>
      item(parent.path).dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
      ),
    );
    expect(document.activeElement).toBe(item(child.path));
    await act(async () =>
      item(child.path).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
    );
    expect(open).toHaveBeenCalledWith(cwd, child.path);
    await act(async () =>
      item(child.path).dispatchEvent(new KeyboardEvent("keydown", { key: "F2", bubbles: true })),
    );
    const rename = document.querySelector<HTMLInputElement>("#session-name")!;
    expect(rename.value).toBe("Shared title");
    const cancel = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
      (button) => button.textContent === "Cancel",
    )!;
    await act(async () => cancel.click());
    expect(document.activeElement).toBe(item(child.path));
    const searchToggle = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent === "Search",
    )!;
    await act(async () => searchToggle.click());
    const search = container.querySelector<HTMLInputElement>("#search-sessions")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        search,
        "child.jsonl",
      );
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(item(parent.path)).toBeNull();
    expect(item(child.path).getAttribute("aria-level")).toBe("3");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  }
});

it("keeps every saved session visible when parent links are missing or cyclic", async () => {
  const cwd = "C:\\project";
  const make = (id: string, parentId: string) => ({
    id,
    cwd,
    path: `C:\\sessions\\${id}.jsonl`,
    parentSessionPath: `C:\\sessions\\${parentId}.jsonl`,
    firstMessage: id,
    modified: "2026-01-01T12:00:00.000Z",
    messageCount: 1,
  });
  const sessions = [
    make("missing", "absent"),
    make("self", "self"),
    make("a", "b"),
    make("b", "a"),
  ];
  const discovery: SessionDiscovery = {
    type: "session-discovery",
    directories: [
      { cwd, sessions, today: [], yesterday: [], last7Days: [], last15Days: [], last30Days: [] },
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
    const all = document.getElementById(`all-${encodeURIComponent(cwd)}`)!;
    for (const session of sessions) {
      expect(
        all.querySelectorAll(`[data-session-file="${CSS.escape(session.path)}"]`),
      ).toHaveLength(1);
    }
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
