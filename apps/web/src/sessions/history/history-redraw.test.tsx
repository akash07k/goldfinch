// @vitest-environment happy-dom
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { SessionHistory } from "contracts";
import { SessionHistoryDialog } from "./session-history-dialog";

const drawn = vi.hoisted(() => vi.fn());
vi.mock("@primer/react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@primer/react")>();
  const Item = (props: ComponentProps<typeof actual.TreeView.Item>) => {
    drawn(props.id);
    return <actual.TreeView.Item {...props} />;
  };
  const TreeView = (props: ComponentProps<typeof actual.TreeView>) => (
    <actual.TreeView {...props} />
  );
  return { ...actual, TreeView: Object.assign(TreeView, actual.TreeView, { Item }) };
});
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const history: SessionHistory = {
  sessionId: "session",
  leafId: "answer",
  latestUserMessageId: "question",
  entries: [
    {
      id: "question",
      parentId: null,
      label: "user: Question",
      restoresText: true,
      searchText: "user Question",
      filters: ["default", "all"],
    },
    {
      id: "answer",
      parentId: "question",
      label: "assistant: Answer",
      restoresText: false,
      searchText: "assistant Answer",
      filters: ["default", "all"],
    },
  ],
};
let container: HTMLDivElement;
let root: Root;

async function render(busy = false, shown = history) {
  await act(async () =>
    root.render(
      <SessionHistoryDialog
        open
        history={shown}
        busy={busy}
        loading={false}
        error=""
        onClose={() => {}}
        onSelect={() => {}}
      />,
    ),
  );
}

async function search(value: string) {
  const input = document.querySelector<HTMLInputElement>("#history-search")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function contextMenu(target: Element) {
  const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  return event;
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  drawn.mockClear();
});

it("draws a row again only when what it shows changes", async () => {
  await render();
  // "e" and "s" each match both entries, so no row has anything new to show.
  drawn.mockClear();
  await search("e");
  await search("s");
  await act(async () => document.querySelector<HTMLInputElement>("#history-summarize")!.click());
  expect(drawn).not.toHaveBeenCalled();

  const [question, answer] = history.entries;
  await render(false, {
    ...history,
    entries: [{ ...question! }, { ...answer!, bookmark: "done" }],
  });
  expect(new Set(drawn.mock.calls.flat())).toEqual(new Set(["history-answer"]));
});

it("opens its menu for entries only, and not while busy", async () => {
  await render();
  const tree = document.querySelector('[role="tree"]')!;
  let event!: MouseEvent;
  await act(async () => (event = contextMenu(tree)));
  expect(event.defaultPrevented).toBe(false);
  expect(document.querySelector('[role="menu"]')).toBeNull();

  await render(true);
  expect(tree.getAttribute("aria-disabled")).toBe("true");
  expect(document.querySelector('[role="menu"]')).toBeNull();
});

it("keeps the browser's menu away from its own open menu", async () => {
  await render();
  await act(async () => contextMenu(document.getElementById("history-question")!));
  let event!: MouseEvent;
  await act(async () => (event = contextMenu(document.querySelector('[role="menu"]')!)));
  expect(event.defaultPrevented).toBe(true);
});
