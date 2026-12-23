import { expect, it } from "vite-plus/test";
import type { SessionHistory } from "contracts";
import { historyTree, type HistoryNode } from "./history-tree";

type Entry = SessionHistory["entries"][number];

function entry(
  id: string,
  parentId: string | null,
  filters: Entry["filters"] = ["default"],
): Entry {
  return { id, parentId, filters, label: id, searchText: id, restoresText: false };
}

const shape = (nodes: HistoryNode[]): unknown[] =>
  nodes.map((node) =>
    node.children.length
      ? [node.branch ? `*${node.entry.id}` : node.entry.id, shape(node.children)]
      : node.branch
        ? `*${node.entry.id}`
        : node.entry.id,
  );

const visible = (candidate: Entry) => candidate.filters.includes("default");

it("keeps a long conversation on one level", () => {
  const entries = Array.from({ length: 3000 }, (_, index) =>
    entry(`${index}`, index ? `${index - 1}` : null),
  );
  const { roots, currentId } = historyTree({ entries, leafId: "2999" }, visible);
  expect(roots).toHaveLength(3000);
  expect(roots.every((node) => node.children.length === 0)).toBe(true);
  expect(currentId).toBe("2999");
});

it("puts each other branch under the entry that replaced it", () => {
  // Parents precede children and later siblings are newer, as the backend sends them.
  const entries = [
    entry("ask", null),
    entry("reply", "ask"),
    entry("old", "reply"),
    entry("first-try", "old"),
    entry("first-more", "first-try"),
    entry("retry", "old"),
    entry("new", "reply"),
    entry("new-reply", "new"),
  ];
  const { roots } = historyTree({ entries, leafId: "new-reply" }, visible);
  expect(shape(roots)).toEqual([
    "ask",
    "reply",
    ["new", [["*old", [["retry", [["*first-try", ["first-more"]]]]]]]],
    "new-reply",
  ]);
});

it("keeps branches left behind the current position and hidden leaves current", () => {
  const entries = [
    entry("ask", null),
    entry("reply", "ask"),
    entry("abandoned", "reply"),
    entry("label", "reply", ["all"]),
  ];
  const back = historyTree({ entries, leafId: "label" }, visible);
  expect(shape(back.roots)).toEqual(["ask", ["reply", ["*abandoned"]]]);
  expect(back.currentId).toBe("reply");

  const start = historyTree({ entries, leafId: null }, visible);
  expect(shape(start.roots)).toEqual([["*ask", ["reply", "abandoned"]]]);
  expect(start.currentId).toBeNull();
});
