// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import type { SessionHistory } from "contracts";
import { SessionHistoryDialog } from "./session-history-dialog";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("shows branches and current position without navigating until a point is selected", async () => {
  const history: SessionHistory = {
    sessionId: "session",
    leafId: "second",
    latestUserMessageId: "first",
    entries: [
      {
        id: "first",
        parentId: null,
        label: "user: First",
        restoresText: true,
        searchText: "user First",
        filters: ["default", "no-tools", "user-only", "all"],
      },
      {
        id: "second",
        parentId: "first",
        label: "assistant: Second",
        restoresText: false,
        searchText: "assistant Second",
        filters: ["default", "no-tools", "all"],
      },
      {
        id: "alternate",
        parentId: "first",
        label: "user: Alternate",
        restoresText: true,
        searchText: "user Alternate",
        filters: ["default", "no-tools", "user-only", "all"],
      },
    ],
  };
  const select = vi.fn();
  const close = vi.fn();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <SessionHistoryDialog
          open
          history={history}
          loading={false}
          busy={false}
          error=""
          onClose={close}
          onSelect={select}
        />,
      ),
    );
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.textContent).toContain("Session history");
    expect(dialog.textContent).toContain("attachments must be added again");
    expect(dialog.querySelector('[role="tree"][aria-label="Session history"]')).not.toBeNull();
    expect(dialog.querySelectorAll('[role="treeitem"]')).toHaveLength(2);
    expect(dialog.querySelector("#history-second")?.getAttribute("aria-current")).toBe("true");
    await vi.waitFor(() => expect(document.activeElement?.id).toBe("history-second"));
    expect(select).not.toHaveBeenCalled();
    const second = dialog.querySelector<HTMLElement>("#history-second")!;
    expect(second.textContent).toContain("assistant: Second (1 other branch)");
    expect(dialog.querySelector("#history-alternate")).toBeNull();
    await act(async () =>
      second.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })),
    );
    expect(dialog.querySelector("#history-second #history-alternate")?.textContent).toBe(
      "Other branch: user: Alternate",
    );
    await act(async () =>
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Home", bubbles: true }),
      ),
    );
    expect(document.activeElement?.id).toBe("history-first");
    expect(select).not.toHaveBeenCalled();
    const alternate = dialog.querySelector<HTMLElement>("#history-alternate")!;
    await act(async () => alternate.focus());
    await act(async () =>
      alternate.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
    );
    expect(select).toHaveBeenCalledWith(history.entries[2]);
    await act(async () =>
      [...dialog.querySelectorAll("button")]
        .find((button) => button.textContent === "Close")!
        .click(),
    );
    expect(close).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("opens actions for the invoked entry without navigating and restores focus on escape", async () => {
  const history: SessionHistory = {
    sessionId: "session",
    leafId: "other",
    latestUserMessageId: "first",
    entries: [
      {
        id: "first",
        parentId: null,
        label: "user: First",
        restoresText: true,
        searchText: "first",
        filters: ["default"],
      },
      {
        id: "other",
        parentId: "first",
        label: "assistant: Other",
        restoresText: false,
        searchText: "other",
        filters: ["default"],
      },
    ],
  };
  const select = vi.fn();
  const setLabel = vi.fn().mockResolvedValue(true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <SessionHistoryDialog
          open
          history={history}
          loading={false}
          busy={false}
          error=""
          onClose={vi.fn()}
          onSelect={select}
          onSetLabel={setLabel}
        />,
      ),
    );
    const other = document.querySelector<HTMLElement>("#history-other")!;
    await act(async () => {
      other.focus();
      other.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ContextMenu", bubbles: true, cancelable: true }),
      );
    });
    expect(select).not.toHaveBeenCalled();
    expect(document.querySelector('[role="menu"]')?.getAttribute("aria-label")).toBe(
      "Actions for assistant: Other",
    );
    const remove = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (item) => item.textContent === "Remove label",
    );
    expect(remove?.getAttribute("aria-disabled")).toBe("true");
    await act(async () =>
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      ),
    );
    await vi.waitFor(() => expect(document.activeElement).toBe(other));
    const first = document.querySelector<HTMLElement>("#history-first")!;
    await act(async () => {
      first.focus();
      other.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    });
    expect(document.querySelector('[role="menu"]')?.getAttribute("aria-label")).toBe(
      "Actions for assistant: Other",
    );
    expect(select).not.toHaveBeenCalled();
    await act(async () =>
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      ),
    );
    await vi.waitFor(() => expect(document.activeElement).toBe(other));
    await act(async () =>
      other.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "F10",
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      ),
    );
    expect(select).not.toHaveBeenCalled();
    const go = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (item) => item.textContent === "Go to entry",
    );
    expect(go).toBeDefined();
    await act(async () => go!.click());
    expect(select).toHaveBeenCalledWith(history.entries[1]);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("focuses the loaded current entry without moving focus the user changed", async () => {
  const history: SessionHistory = {
    sessionId: "session",
    leafId: "second",
    latestUserMessageId: "first",
    entries: [
      {
        id: "first",
        parentId: null,
        label: "user: First",
        restoresText: true,
        searchText: "user First",
        filters: ["default", "no-tools", "user-only", "all"],
      },
      {
        id: "second",
        parentId: "first",
        label: "assistant: Second",
        restoresText: false,
        searchText: "assistant Second",
        filters: ["default", "no-tools", "all"],
      },
    ],
  };
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const render = async (loading: boolean) =>
    act(async () =>
      root.render(
        <SessionHistoryDialog
          open
          history={loading ? undefined : history}
          loading={loading}
          busy={false}
          error=""
          onClose={vi.fn()}
          onSelect={vi.fn()}
        />,
      ),
    );
  try {
    await render(true);
    await vi.waitFor(() => expect(document.activeElement?.textContent).toBe("Close"));
    await render(false);
    expect(document.activeElement?.id).toBe("history-second");

    await render(true);
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    dialog.tabIndex = -1;
    dialog.focus();
    await render(false);
    expect(document.activeElement).toBe(dialog);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("focuses the first entry when history has no current entry", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <SessionHistoryDialog
          open
          history={{
            sessionId: "session",
            leafId: null,
            latestUserMessageId: "first",
            entries: [
              {
                id: "first",
                parentId: null,
                label: "user: First",
                restoresText: true,
                searchText: "user First",
                filters: ["default", "no-tools", "user-only", "all"],
              },
            ],
          }}
          loading={false}
          busy={false}
          error=""
          onClose={vi.fn()}
          onSelect={vi.fn()}
        />,
      ),
    );
    await vi.waitFor(() => expect(document.activeElement?.id).toBe("history-first"));
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("restores the tree after a confirmation when the dialog holds focus during cleanup", async () => {
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
  const history: SessionHistory = {
    sessionId: "session",
    leafId: "other",
    latestUserMessageId: "first",
    entries: [
      {
        id: "first",
        parentId: null,
        label: "user: First",
        restoresText: true,
        searchText: "user First",
        filters: ["default", "no-tools", "user-only", "all"],
      },
      {
        id: "other",
        parentId: "first",
        label: "assistant: Other",
        restoresText: false,
        searchText: "assistant Other",
        filters: ["default", "no-tools", "all"],
      },
    ],
  };
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const render = async (confirming: boolean, busy: boolean) =>
    act(async () =>
      root.render(
        <SessionHistoryDialog
          open
          history={history}
          loading={false}
          busy={busy}
          confirming={confirming}
          error=""
          onClose={vi.fn()}
          onSelect={vi.fn()}
        />,
      ),
    );
  try {
    await render(false, false);
    await render(true, true);
    await render(false, true);
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    dialog.focus();
    expect(document.activeElement).toBe(dialog);
    await render(false, false);
    act(() => {
      dialog.focus();
      vi.advanceTimersByTime(20);
    });
    expect(document.activeElement?.id).toBe("history-other");
    await render(true, true);
    await render(false, true);
    await render(false, false);
    const first = document.querySelector<HTMLElement>("#history-first")!;
    act(() => {
      first.focus();
      vi.advanceTimersByTime(20);
    });
    expect(document.activeElement).toBe(first);
    await render(true, true);
    await render(false, true);
    await render(false, false);
    const close = [...document.querySelectorAll("button")].find(
      (button) => button.textContent === "Close",
    )!;
    act(() => {
      close.focus();
      vi.advanceTimersByTime(20);
    });
    expect(document.activeElement).toBe(close);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
  }
});

it("identifies an empty tree and a position before the first entry", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <SessionHistoryDialog
          open
          history={{ sessionId: "session", leafId: null, latestUserMessageId: null, entries: [] }}
          loading={false}
          busy={false}
          error=""
          onClose={vi.fn()}
          onSelect={vi.fn()}
        />,
      ),
    );
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.textContent).toContain("Current position: before the first entry.");
    expect(dialog.textContent).toContain("No history entries.");
    expect(dialog.querySelector('[aria-current="true"]')).toBeNull();
    await vi.waitFor(() => expect(document.activeElement?.textContent).toBe("Close"));
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("focuses the cancel action when confirming draft replacement", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const answer = vi.fn();
  try {
    await act(async () =>
      root.render(
        <SessionHistoryDialog
          open
          history={{ sessionId: "session", leafId: null, latestUserMessageId: null, entries: [] }}
          loading={false}
          busy={false}
          error=""
          onClose={vi.fn()}
          onSelect={vi.fn()}
          onConfirm={answer}
        />,
      ),
    );
    await act(async () =>
      root.render(
        <SessionHistoryDialog
          open
          history={{ sessionId: "session", leafId: null, latestUserMessageId: null, entries: [] }}
          loading={false}
          busy
          error=""
          confirming
          confirmingAttachments={["sample.png"]}
          onClose={vi.fn()}
          onSelect={vi.fn()}
          onConfirm={answer}
        />,
      ),
    );
    expect(document.activeElement?.textContent).toBe("Cancel");
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    const title = document.getElementById(dialog.getAttribute("aria-labelledby")!);
    const description = document.getElementById(dialog.getAttribute("aria-describedby")!);
    expect(title?.textContent).toBe("Replace your unsent draft with historical text?");
    expect(description?.textContent).toContain("These unsent attachments will be discarded:");
    expect(dialog.textContent).toContain("sample.png");
    const buttons = [...document.querySelectorAll("button")];
    await act(async () => buttons.find((button) => button.textContent === "Cancel")?.click());
    expect(answer).toHaveBeenCalledWith(false);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
