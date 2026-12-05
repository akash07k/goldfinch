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
              <Toolbar.Button render={<Button />} disabled focusableWhenDisabled={false}>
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

