// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import type { SessionHistory } from "contracts";
import { loadHistoryText } from "../../conversation/conversation";
import { announceForeground } from "../../feedback/foreground-announcement";
import { writeClipboardText } from "../../platform/clipboard";
import { SessionHistoryDialog } from "./session-history-dialog";

vi.mock("../../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
vi.mock("../../conversation/conversation", () => ({
  loadHistoryText: vi.fn(async () => "full text"),
}));
vi.mock("../../platform/clipboard", () => ({ writeClipboardText: vi.fn(async () => true) }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("filters and searches Pi history while preserving visible branches and position", async () => {
  const history: SessionHistory = {
    sessionId: "session",
    leafId: "answer",
    latestUserMessageId: "first",
    entries: [
      {
        id: "first",
        parentId: null,
        label: "user: First...",
        restoresText: true,
        searchText: `user ${"x".repeat(130)} hidden phrase`,
        filters: ["default", "no-tools", "user-only", "all"],
      },
      {
        id: "tool",
        parentId: "first",
        label: "toolResult: Result",
        restoresText: false,
        searchText: "toolResult result",
        filters: ["default", "all"],
      },
      {
        id: "answer",
        parentId: "tool",
        label: "assistant: Answer",
        restoresText: false,
        searchText: "assistant Answer",
        filters: ["default", "no-tools", "all"],
      },
      {
        id: "alternate",
        parentId: "tool",
        label: "user: Alternate",
        restoresText: true,
        searchText: "milestone user Alternate",
        bookmark: "milestone",
        bookmarkTime: Date.now() - 7_200_000,
        filters: ["default", "no-tools", "user-only", "labeled-only", "all"],
      },
      {
        id: "setting",
        parentId: "answer",
        label: "Thinking: high",
        restoresText: false,
        searchText: "thinking high",
        filters: ["all"],
      },
    ],
  };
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
          onSelect={vi.fn()}
        />,
      ),
    );
    const filter = document.querySelector<HTMLSelectElement>("#history-filter")!;
    const search = document.querySelector<HTMLInputElement>("#history-search")!;
    const setFilter = async (value: string) =>
      act(async () => {
        filter.value = value;
        filter.dispatchEvent(new Event("change", { bubbles: true }));
      });

    const setSearch = async (value: string) =>
      act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
          search,
          value,
        );
        search.dispatchEvent(new Event("input", { bubbles: true }));
      });
    vi.useFakeTimers();
    expect(document.body.textContent).toContain("4 history entries.");
    expect(search.getAttribute("aria-describedby")).toBe("history-search-description");
    expect(document.getElementById("history-search-description")?.textContent).toContain(
      "first 200 characters",
    );
    expect(document.querySelector("#history-tool")).not.toBeNull();
    expect(document.querySelector("#history-setting")).toBeNull();
    await setFilter("no-tools");
    expect(document.querySelector("#history-tool")).toBeNull();
    expect(document.querySelector("#history-answer #history-alternate")).not.toBeNull();
    expect(document.querySelector("#history-answer")?.getAttribute("aria-current")).toBe("true");
    await setFilter("user-only");
    expect(document.querySelector("#history-answer")).toBeNull();
    expect(document.body.textContent).toContain("2 history entries.");
    expect(announceForeground).not.toHaveBeenCalledWith("2 history entries found.");
    await act(async () => vi.advanceTimersByTime(500));
    expect(announceForeground).toHaveBeenCalledWith("2 history entries found.");
    expect(document.body.textContent).toContain(
      "Current position: assistant: Answer (outside filtered results).",
    );
    await setSearch("HIDDEN phrase");
    expect(document.querySelector("#history-first")).not.toBeNull();
    expect(document.querySelector("#history-alternate")).toBeNull();
    expect(document.body.textContent).toContain("1 history entry.");
    expect(announceForeground).not.toHaveBeenCalledWith("1 history entry found.");
    await setSearch("not found");
    expect(document.body.textContent).toContain("0 history entries.");
    expect(document.body.textContent).toContain("No matching history entries.");
    expect(document.querySelector('[role="status"]')).toBeNull();
    await act(async () => vi.advanceTimersByTime(500));
    expect(announceForeground).toHaveBeenCalledWith("No matching history entries.");
    await setSearch("");
    await act(async () => vi.advanceTimersByTime(500));
    expect(announceForeground).toHaveBeenCalledWith("Search cleared. 2 history entries.");
    await setFilter("labeled-only");
    expect(document.querySelector("#history-alternate")?.textContent).toContain("[milestone]");
    expect(document.querySelector("#history-alternate")?.textContent).toContain(
      "- labelled 2 hours",
    );
    expect(document.querySelectorAll('[role="treeitem"]')).toHaveLength(1);
    await act(async () => vi.advanceTimersByTime(500));
    expect(announceForeground).toHaveBeenCalledWith("1 history entry found.");
    vi.mocked(announceForeground).mockClear();
    await act(async () =>
      root.render(
        <SessionHistoryDialog
          open
          history={{ ...history }}
          loading={false}
          busy={false}
          error=""
          onClose={vi.fn()}
          onSelect={vi.fn()}
        />,
      ),
    );
    await act(async () => vi.advanceTimersByTime(500));
    expect(announceForeground).not.toHaveBeenCalled();
    await setFilter("all");
    expect(document.querySelector("#history-setting")).not.toBeNull();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.clearAllMocks();
  }
});

it("copies, finds branch points and filters with keys on a history entry", async () => {
  const entry = (id: string, parentId: string | null, filters: ("default" | "user-only")[]) => ({
    id,
    parentId,
    label: id,
    restoresText: false,
    searchText: id,
    filters,
  });
  const history: SessionHistory = {
    sessionId: "session",
    leafId: "answer",
    latestUserMessageId: "first",
    entries: [
      entry("first", null, ["default", "user-only"]),
      entry("fork", "first", ["default"]),
      entry("answer", "fork", ["default"]),
      entry("alternate", "fork", ["default"]),
    ],
  };
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const press = async (key: string) =>
    act(async () => {
      document.activeElement!.dispatchEvent(
        new KeyboardEvent("keydown", { key, ctrlKey: true, bubbles: true, cancelable: true }),
      );
    });
  const focused = () => document.activeElement?.id;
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
          onSelect={vi.fn()}
        />,
      ),
    );
    await act(async () => document.querySelector<HTMLElement>("#history-first")!.focus());
    await press("ArrowRight");
    expect(focused()).toBe("history-answer");
    await press("ArrowRight");
    expect(focused()).toBe("history-answer");
    expect(announceForeground).toHaveBeenCalledWith("No later entry with other branches.");

    await press("c");
    expect(loadHistoryText).toHaveBeenCalledWith("session", "answer");
    expect(writeClipboardText).toHaveBeenCalledWith("full text");
    expect(announceForeground).toHaveBeenCalledWith("Entry text copied.");

    // A slow earlier copy must not replace a later one.
    let finish!: (text: string) => void;
    vi.mocked(loadHistoryText).mockImplementationOnce(
      () => new Promise((resolve) => (finish = resolve)),
    );
    await press("c");
    // Text still selected behind the dialog does not take over Ctrl+C.
    const outside = document.body.appendChild(document.createElement("p"));
    outside.textContent = "selected elsewhere";
    window.getSelection()!.selectAllChildren(outside);
    await press("c");
    await act(async () => finish("stale text"));
    window.getSelection()!.removeAllRanges();
    outside.remove();
    expect(loadHistoryText).toHaveBeenCalledTimes(3);
    expect(writeClipboardText).toHaveBeenCalledTimes(2);
    expect(writeClipboardText).not.toHaveBeenCalledWith("stale text");

    vi.useFakeTimers();
    await press("u");
    expect(document.querySelectorAll('[role="treeitem"]')).toHaveLength(1);
    expect(focused()).toBe("history-first");
    await act(async () => vi.advanceTimersByTime(500));
    expect(announceForeground).toHaveBeenCalledWith("User messages filter. 1 history entry found.");
    await press("u");
    // The other branch stays collapsed.
    expect(document.querySelectorAll('[role="treeitem"]')).toHaveLength(3);
    expect(focused()).toBe("history-first");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.clearAllMocks();
  }
});

it("reports an empty history accurately when filtering", async () => {
  const history: SessionHistory = {
    sessionId: "session",
    leafId: null,
    latestUserMessageId: null,
    entries: [],
  };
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
          onSelect={vi.fn()}
        />,
      ),
    );
    vi.useFakeTimers();
    vi.mocked(announceForeground).mockClear();
    const filter = document.querySelector<HTMLSelectElement>("#history-filter");
    if (!filter) throw new Error("Missing history filter");
    await act(async () => {
      filter.value = "all";
      filter.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => vi.advanceTimersByTime(500));
    expect(announceForeground).toHaveBeenCalledExactlyOnceWith("No history entries.");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.clearAllMocks();
  }
});

it("uses the saved Pi filter when history loads and again when reopened", async () => {
  const history: SessionHistory = {
    sessionId: "session",
    leafId: null,
    latestUserMessageId: null,
    treeFilterMode: "user-only",
    entries: [],
  };
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const render = async (open: boolean, value?: SessionHistory) =>
    act(async () =>
      root.render(
        <SessionHistoryDialog
          open={open}
          history={value}
          loading={!value}
          busy={false}
          error=""
          onClose={vi.fn()}
          onSelect={vi.fn()}
        />,
      ),
    );
  try {
    await render(true);
    await render(true, history);
    const filter = document.querySelector<HTMLSelectElement>("#history-filter")!;
    expect(filter.value).toBe("user-only");
    await act(async () => {
      filter.value = "all";
      filter.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await render(true, { ...history });
    expect(filter.value).toBe("all");
    await render(false);
    await render(true, history);
    expect(document.querySelector<HTMLSelectElement>("#history-filter")?.value).toBe("user-only");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  }
});
