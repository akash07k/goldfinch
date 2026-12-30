import { memo } from "react";
import { TreeView } from "@primer/react";
import type { HistoryRow } from "./history-tree";
import type { HistoryTreeHandlers } from "./history-tree-view";

type Props = { row: HistoryRow; handlers: HistoryTreeHandlers; hasMenu: boolean };

function sameRow(a: HistoryRow, b: HistoryRow): boolean {
  return (
    a.id === b.id &&
    a.text === b.text &&
    a.current === b.current &&
    a.split === b.split &&
    a.expanded === b.expanded &&
    a.children.length === b.children.length &&
    a.children.every((child, index) => sameRow(child, b.children[index]!))
  );
}

export const HistoryItem = memo(
  Item,
  (previous, next) =>
    previous.handlers === next.handlers &&
    previous.hasMenu === next.hasMenu &&
    sameRow(previous.row, next.row),
);

function Item({ row, handlers, hasMenu }: Props) {
  return (
    <TreeView.Item
      id={`history-${encodeURIComponent(row.id)}`}
      data-entry-id={row.id}
      data-split={row.split ? "" : undefined}
      aria-haspopup={hasMenu ? "menu" : undefined}
      current={row.current}
      expanded={row.expanded}
      onExpandedChange={(expanded) => handlers.toggle(row.id, expanded)}
      onSelect={() => handlers.action("select", row.id)}
    >
      {row.text}
      {row.children.length > 0 && (
        <TreeView.SubTree>
          {row.children.map((child) => (
            <HistoryItem key={child.id} row={child} handlers={handlers} hasMenu={hasMenu} />
          ))}
        </TreeView.SubTree>
      )}
    </TreeView.Item>
  );
}
