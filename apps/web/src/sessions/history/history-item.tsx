import { useRef, useState } from "react";
import { ContextMenu } from "@base-ui/react/context-menu";
import { TreeView } from "@primer/react";
import { EllipsisIcon } from "lucide-react";
import type { SessionHistory } from "contracts";
import { Button } from "@/components/ui/button";
import { cancelIgnoredEscape } from "../../escape-key";

type Entry = SessionHistory["entries"][number];
export type HistoryNode = { entry: Entry; children: HistoryNode[] };

export function HistoryItem({
  node,
  leafId,
  busy,
  onSelect,
  onEditLabel,
  onRemoveLabel,
}: {
  node: HistoryNode;
  leafId: string | null;
  busy: boolean;
  onSelect: (entry: Entry) => void;
  onEditLabel?: (entry: Entry) => void;
  onRemoveLabel?: (entry: Entry) => void;
}) {
  const item = useRef<HTMLLIElement>(null);
  const [open, setOpen] = useState(false);
  const [anchorToItem, setAnchorToItem] = useState(false);
  function openAtItem() {
    item.current?.focus();
    setAnchorToItem(true);
    setOpen(true);
  }
  return (
    <ContextMenu.Root
      open={open}
      disabled={busy}
      onOpenChange={(next, details) => {
        if (!next && details.reason === "escape-key" && cancelIgnoredEscape(details)) return;
        setOpen(next);
      }}
    >
      <ContextMenu.Trigger
        render={
          <TreeView.Item
            ref={item}
            id={`history-${encodeURIComponent(node.entry.id)}`}
            current={node.entry.id === leafId}
            defaultExpanded
            aria-disabled={busy}
            onContextMenuCapture={(event) => {
              if (
                event.target instanceof Element &&
                event.target.closest('[role="treeitem"]') === event.currentTarget
              ) {
                event.currentTarget.focus();
                setAnchorToItem(false);
              }
            }}
            onKeyDownCapture={(event) => {
              if (
                event.target !== event.currentTarget ||
                event.repeat ||
                event.nativeEvent.isComposing ||
                event.nativeEvent.keyCode === 229 ||
                event.ctrlKey ||
                event.altKey ||
                event.metaKey ||
                !(event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey))
              )
                return;
              event.preventDefault();
              event.stopPropagation();
              if (!busy) openAtItem();
            }}
            onSelect={() => {
              if (!busy) onSelect(node.entry);
            }}
          >
            {node.entry.bookmark
              ? `[${node.entry.bookmark}] ${node.entry.label}`
              : node.entry.label}
            <TreeView.TrailingVisual>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={`Actions for ${node.entry.label}`}
                aria-haspopup="menu"
                aria-expanded={open}
                disabled={busy}
                onMouseDown={(event) => event.preventDefault()}
                onKeyDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                  event.stopPropagation();
                  openAtItem();
                }}
              >
                <EllipsisIcon />
              </Button>
            </TreeView.TrailingVisual>
            {node.children.length > 0 && (
              <TreeView.SubTree>
                {node.children.map((child) => (
                  <HistoryItem
                    key={child.entry.id}
                    node={child}
                    leafId={leafId}
                    busy={busy}
                    onSelect={onSelect}
                    onEditLabel={onEditLabel}
                    onRemoveLabel={onRemoveLabel}
                  />
                ))}
              </TreeView.SubTree>
            )}
          </TreeView.Item>
        }
      />
      <ContextMenu.Portal>
        <ContextMenu.Positioner anchor={anchorToItem ? item : undefined}>
          <ContextMenu.Popup
            aria-label={`Actions for ${node.entry.label}`}
            className="rounded-md border bg-popover p-1 text-popover-foreground shadow-md"
            finalFocus={() => (item.current?.isConnected ? item.current : false)}
            onClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => event.stopPropagation()}
          >
            {onEditLabel && (
              <ContextMenu.Item
                className="cursor-default rounded-sm px-3 py-2 outline-none focus:bg-accent focus:text-accent-foreground"
                onClick={() => onEditLabel(node.entry)}
              >
                Edit label
              </ContextMenu.Item>
            )}
            {onRemoveLabel && (
              <ContextMenu.Item
                className="cursor-default rounded-sm px-3 py-2 outline-none focus:bg-accent focus:text-accent-foreground"
                disabled={!node.entry.bookmark}
                onClick={() => onRemoveLabel(node.entry)}
              >
                Remove label
              </ContextMenu.Item>
            )}
            <ContextMenu.Item
              className="cursor-default rounded-sm px-3 py-2 outline-none focus:bg-accent focus:text-accent-foreground"
              onClick={() => onSelect(node.entry)}
            >
              Go to entry
            </ContextMenu.Item>
          </ContextMenu.Popup>
        </ContextMenu.Positioner>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}
