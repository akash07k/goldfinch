// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import type { NavigationAction, NavigationPreferences, SessionDiscovery } from "contracts";
import { announceForeground } from "../../../feedback/foreground-announcement";
import { toastForeground } from "../../../feedback/foreground-toast";
import { SessionTree } from "./session-tree";

vi.mock("../../../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
vi.mock("../../../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const cwd = "C:\\project";
const sessions = ["first", "second", "empty"].map((id) => ({
  id,
  path: `C:\\sessions\\${id}.jsonl`,
  cwd,
  name: id,
  firstMessage: "",
  modified: "2026-01-01T00:00:00.000Z",
  messageCount: id === "empty" ? 0 : 1,
}));
const discovery: SessionDiscovery = {
  type: "session-discovery",
  directories: [
    { cwd, sessions, today: [], yesterday: [], last7Days: [], last15Days: [], last30Days: [] },
  ],
  errors: [],
};
const emptyPreferences: NavigationPreferences = { pinnedDirectories: [], pinnedSessions: [] };

function applyAction(
  current: NavigationPreferences,
  action: NavigationAction,
): NavigationPreferences {
  if (action.kind === "directory")
    return {
      ...current,
      pinnedDirectories: action.pinned ? [action.cwd] : [],
    };
  if (action.kind === "session")
    return {
      ...current,
      pinnedSessions: action.pinned
        ? [...current.pinnedSessions, { cwd: action.cwd, sessionFile: action.sessionFile }]
        : current.pinnedSessions.filter((pin) => pin.sessionFile !== action.sessionFile),
    };
  const pinnedSessions = [...current.pinnedSessions];
  const index = pinnedSessions.findIndex((pin) => pin.sessionFile === action.sessionFile);
  const [entry] = pinnedSessions.splice(index, 1);
  pinnedSessions.splice(index + (action.direction === "up" ? -1 : 1), 0, entry!);
  return { ...current, pinnedSessions };
}

async function openMenu(item: HTMLElement) {
  await act(async () => {
    item.focus();
    item.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  });
  const menu = document.querySelector<HTMLElement>('[role="menu"]');
  if (!menu) throw new Error("Missing context menu");
  return menu;
}

async function choose(menu: HTMLElement, label: string) {
  const item = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((element) =>
    element.textContent?.startsWith(label),
  );
  if (!item) throw new Error(`Missing menu action: ${label}`);
  await act(async () => item.click());
}

it("offers the directory creation action independently of pin management", async () => {
  const onNewSession = vi.fn();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <SessionTree
          discovery={discovery}
          canOpen
          canManage={false}
          onOpen={vi.fn()}
          onNewSession={onNewSession}
        />,
      ),
    );
    const directory = document.getElementById(`cwd-${encodeURIComponent(cwd)}`);
    if (!directory) throw new Error("Missing directory");
    const menu = await openMenu(directory);
    await choose(menu, "New session here");
    expect(onNewSession).toHaveBeenCalledWith(cwd);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("keeps history and rename available while a pin save is pending", async () => {
  let finish!: (value: NavigationPreferences) => void;
  const onNavigation = vi.fn(
    () => new Promise<NavigationPreferences>((resolve) => (finish = resolve)),
  );
  const onOpenHistory = vi.fn();
  const onOpen = vi.fn();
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
          onOpen={onOpen}
          onOpenHistory={onOpenHistory}
          navigation={emptyPreferences}
          onNavigation={onNavigation}
        />,
      ),
    );
    const first = document.getElementById(`session-${encodeURIComponent(sessions[0]!.path)}`)!;
    const second = document.getElementById(`session-${encodeURIComponent(sessions[1]!.path)}`)!;
    await choose(await openMenu(first), "Pin session");
    const menu = await openMenu(second);
    const action = (label: string) =>
      [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) =>
        item.textContent?.startsWith(label),
      )!;
    expect(action("Session history").getAttribute("aria-disabled")).not.toBe("true");
    expect(action("Rename session").getAttribute("aria-disabled")).not.toBe("true");
    expect(action("Pin session").getAttribute("aria-disabled")).toBe("true");
    expect(action("Delete session").getAttribute("aria-disabled")).toBe("true");
    await choose(menu, "Session history");
    expect(onOpenHistory).toHaveBeenCalledWith(cwd, sessions[1]!.path);
    expect(onOpen).not.toHaveBeenCalled();
    await act(async () => {
      second.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true }));
      second.dispatchEvent(
        new KeyboardEvent("keydown", { key: "p", ctrlKey: true, bubbles: true }),
      );
    });
    expect(onNavigation).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(vi.mocked(announceForeground).mock.calls.slice(-2)).toEqual([
      ["A pin change is still saving."],
      ["A pin change is still saving."],
    ]);
    await act(async () =>
      finish({
        ...emptyPreferences,
        pinnedSessions: [{ cwd, sessionFile: sessions[0]!.path }],
      }),
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("offers history when opening is allowed but session management is unavailable", async () => {
  const onOpenHistory = vi.fn();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <SessionTree
          discovery={discovery}
          canOpen
          canManage={false}
          onOpen={vi.fn()}
          onOpenHistory={onOpenHistory}
          onNavigation={vi.fn()}
        />,
      ),
    );
    const item = document.getElementById(`session-${encodeURIComponent(sessions[0]!.path)}`)!;
    const menu = await openMenu(item);
    const rename = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((entry) =>
      entry.textContent?.startsWith("Rename session"),
    );
    expect(rename?.getAttribute("aria-disabled")).toBe("true");
    await choose(menu, "Session history");
    expect(onOpenHistory).toHaveBeenCalledWith(cwd, sessions[0]!.path);
    vi.mocked(announceForeground).mockClear();
    for (const init of [{ key: "F2" }, { key: "Delete" }, { key: "p", ctrlKey: true }])
      await act(async () =>
        item.dispatchEvent(new KeyboardEvent("keydown", { ...init, bubbles: true })),
      );
    expect(vi.mocked(announceForeground).mock.calls).toEqual([
      ["Session controls are unavailable."],
      ["Session controls are unavailable."],
      ["Session controls are unavailable."],
    ]);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("pins directories by context menu without assigning session slots", async () => {
  const actions: NavigationAction[] = [];
  function Harness() {
    const [navigation, setNavigation] = useState(emptyPreferences);
    return (
      <SessionTree
        discovery={discovery}
        canOpen
        canManage
        onOpen={vi.fn()}
        navigation={navigation}
        onNavigation={async (action) => {
          actions.push(action);
          const saved = applyAction(navigation, action);
          setNavigation(saved);
          return saved;
        }}
      />
    );
  }
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Harness />));
    const directory = document.getElementById(`cwd-${encodeURIComponent(cwd)}`);
    if (!directory) throw new Error("Missing directory");
    const directoryMenu = await openMenu(directory);
    expect(directoryMenu.textContent).toContain("Pin directory (P)");
    const again = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    directoryMenu.dispatchEvent(again);
    expect(again.defaultPrevented).toBe(true);
    await act(async () =>
      directoryMenu.dispatchEvent(
        new KeyboardEvent("keydown", { key: "p", bubbles: true, cancelable: true }),
      ),
    );
    expect(directory.getAttribute("aria-haspopup")).toBe("menu");
    expect(announceForeground).toHaveBeenLastCalledWith(`${cwd} pinned.`);
    expect(actions).toEqual([{ kind: "directory", cwd, pinned: true }]);
    expect(directory.textContent).toContain(`${cwd}) - pinned`);
    const pinned = document.getElementById(`pinned-${encodeURIComponent(cwd)}`);
    expect(pinned?.querySelectorAll('[role="treeitem"]')).toHaveLength(3);
    expect(pinned?.textContent).not.toContain("pinned 1");
    expect(pinned?.hasAttribute("aria-haspopup")).toBe(false);
    const groupMenu = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    await act(async () => pinned?.dispatchEvent(groupMenu));
    expect(groupMenu.defaultPrevented).toBe(false);
    expect(document.querySelector('[role="menu"]')).toBeNull();
    await choose(await openMenu(directory), "Unpin directory");
    expect(announceForeground).toHaveBeenLastCalledWith(`${cwd} unpinned.`);
    expect(document.getElementById(`pinned-${encodeURIComponent(cwd)}`)).toBeNull();
    const shortcut = new KeyboardEvent("keydown", {
      key: "p",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    await act(async () => {
      directory.focus();
      directory.dispatchEvent(shortcut);
    });
    expect(shortcut.defaultPrevented).toBe(true);
    expect(actions.at(-1)).toEqual({ kind: "directory", cwd, pinned: true });
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("pins saved sessions, exposes slot order and reorders through the context menu", async () => {
  const actions: NavigationAction[] = [];
  function Harness() {
    const [navigation, setNavigation] = useState(emptyPreferences);
    return (
      <SessionTree
        discovery={discovery}
        canOpen
        canManage
        onOpen={vi.fn()}
        navigation={navigation}
        onNavigation={async (action) => {
          actions.push(action);
          const saved = applyAction(navigation, action);
          setNavigation(saved);
          return saved;
        }}
      />
    );
  }
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Harness />));
    const first = document.getElementById(`session-${encodeURIComponent(sessions[0]!.path)}`)!;
    const second = document.getElementById(`session-${encodeURIComponent(sessions[1]!.path)}`)!;
    const empty = document.getElementById(`session-${encodeURIComponent(sessions[2]!.path)}`)!;
    const emptyMenu = await openMenu(empty);
    expect(
      [...emptyMenu.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent),
    ).toEqual(["Pin session (P)", "Rename session... (R)", "Delete session... (D)"]);
    expect(
      [...emptyMenu.querySelectorAll<HTMLElement>('[role="menuitem"]')]
        .find((element) => element.textContent?.startsWith("Pin session"))
        ?.getAttribute("aria-disabled"),
    ).toBe("true");
    await act(async () =>
      emptyMenu.dispatchEvent(
        new KeyboardEvent("keydown", { key: "p", bubbles: true, cancelable: true }),
      ),
    );
    expect(actions).toHaveLength(0);
    await act(async () =>
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
    );
    await choose(await openMenu(first), "Pin session");
    expect(announceForeground).toHaveBeenLastCalledWith("Pinned: first, to slot 1");
    await choose(await openMenu(second), "Pin session");
    expect(first.textContent).toContain("pinned 1");
    expect(second.textContent).toContain("pinned 2");
    const reorderMenu = await openMenu(second);
    await act(async () =>
      reorderMenu.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })),
    );
    await act(async () =>
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
      ),
    );
    expect(document.activeElement?.textContent).toContain("Move pin up");
    await act(async () =>
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "u", bubbles: true, cancelable: true }),
      ),
    );
    expect(second.textContent).toContain("pinned 1");
    expect(first.textContent).toContain("pinned 2");
    const pinned = document.getElementById(`pinned-${encodeURIComponent(cwd)}`)!;
    expect(
      [...pinned.querySelectorAll<HTMLElement>('[role="treeitem"]')].map((item) => item.id),
    ).toEqual([
      `pinned-session-${encodeURIComponent(sessions[1]!.path)}`,
      `pinned-session-${encodeURIComponent(sessions[0]!.path)}`,
    ]);
    expect(actions.at(-1)).toEqual({
      kind: "move",
      sessionFile: sessions[1]!.path,
      direction: "up",
    });
    const downMenu = await openMenu(second);
    await act(async () =>
      downMenu.dispatchEvent(
        new KeyboardEvent("keydown", { key: "n", bubbles: true, cancelable: true }),
      ),
    );
    expect(actions.at(-1)).toEqual({
      kind: "move",
      sessionFile: sessions[1]!.path,
      direction: "down",
    });
    const pinnedSecond = document.getElementById(
      `pinned-session-${encodeURIComponent(sessions[1]!.path)}`,
    )!;
    await choose(await openMenu(pinnedSecond), "Unpin session");
    expect(announceForeground).toHaveBeenLastCalledWith("second unpinned.");
    expect(document.getElementById(pinnedSecond.id)).toBeNull();
    expect(document.activeElement).toBe(second);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it.each([
  { slot: 10, message: "Pinned: first, to slot 10", label: "pinned 10" },
  { slot: 11, message: "Pinned: first; no shortcut assigned.", label: "pinned" },
])(
  "announces saved slot $slot rather than a stale client ordering",
  async ({ slot, message, label }) => {
    const saved: NavigationPreferences = {
      pinnedDirectories: [],
      pinnedSessions: [
        ...Array.from({ length: slot - 1 }, (_, index) => ({
          cwd,
          sessionFile: `C:\\sessions\\other-${index}.jsonl`,
        })),
        { cwd, sessionFile: sessions[0]!.path },
      ],
    };
    function Harness() {
      const [navigation, setNavigation] = useState(emptyPreferences);
      return (
        <SessionTree
          discovery={discovery}
          canOpen
          canManage
          onOpen={vi.fn()}
          navigation={navigation}
          onNavigation={async () => {
            setNavigation(saved);
            return saved;
          }}
        />
      );
    }
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () => root.render(<Harness />));
      const item = document.getElementById(`session-${encodeURIComponent(sessions[0]!.path)}`)!;
      await choose(await openMenu(item), "Pin session");
      expect(announceForeground).toHaveBeenLastCalledWith(message);
      expect(item.textContent).toContain(label);
      expect(item.textContent).not.toContain("pinned 0");
    } finally {
      await act(async () => root.unmount());
      container.remove();
      vi.clearAllMocks();
    }
  },
);

it.each([false, true])(
  "reports pin changes failing without announcing success (pinned: %s)",
  async (pinned) => {
    vi.mocked(announceForeground).mockClear();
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
            navigation={{
              ...emptyPreferences,
              pinnedSessions: pinned ? [{ cwd, sessionFile: sessions[0]!.path }] : [],
            }}
            onNavigation={vi.fn().mockRejectedValue(new Error("Cannot save pins"))}
          />,
        ),
      );
      const item = document.getElementById(`session-${encodeURIComponent(sessions[0]!.path)}`)!;
      await choose(await openMenu(item), pinned ? "Unpin session" : "Pin session");
      expect(container.textContent).toContain("Cannot save pins");
      expect(container.querySelector('[role="alert"]')).toBeNull();
      expect(toastForeground).toHaveBeenCalledWith("Cannot update pins: Cannot save pins", "error");
      expect(announceForeground).not.toHaveBeenCalled();
    } finally {
      await act(async () => root.unmount());
      container.remove();
      vi.clearAllMocks();
    }
  },
);

it("reports an unconfirmed saved session pin without announcing success", async () => {
  vi.mocked(announceForeground).mockClear();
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
          navigation={emptyPreferences}
          onNavigation={vi.fn().mockResolvedValue(emptyPreferences)}
        />,
      ),
    );
    const item = document.getElementById(`session-${encodeURIComponent(sessions[0]!.path)}`)!;
    await choose(await openMenu(item), "Pin session");
    expect(container.textContent).toContain("Cannot confirm the saved session pin.");
    expect(toastForeground).toHaveBeenCalledWith(
      "Cannot update pins: Cannot confirm the saved session pin.",
      "error",
    );
    expect(announceForeground).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  }
});
