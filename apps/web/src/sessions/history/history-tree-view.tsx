import { memo, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { ContextMenu } from "@base-ui/react/context-menu";
import { TreeView } from "@primer/react";
import type { SessionHistory } from "contracts";
import { cancelIgnoredEscape } from "../../escape-key";
import { activateMenuAccelerator } from "../navigation/tree/session-menu";
import { HistoryItem } from "./history-item";
import type { HistoryRow } from "./history-tree";

type Entry = SessionHistory["entries"][number];
export type HistoryAction = "select" | "copy" | "edit" | "remove";
/** Must keep the same identity between renders, or every row is drawn again. */
export type HistoryTreeHandlers = {
  action: (action: HistoryAction, id: string) => void;
  toggle: (id: string, expanded: boolean) => void;
  focus: (id: string) => void;
  keys: (event: KeyboardEvent<HTMLDivElement>) => void;
};

const menuItem =
  "cursor-default rounded-sm px-3 py-2 outline-none focus:bg-accent focus:text-accent-foreground";

function itemOf(target: EventTarget) {
  return target instanceof Element ? target.closest<HTMLElement>('[role="treeitem"]') : null;
}

export const HistoryTreeView = memo(function HistoryTreeView({
  rows,
  entries,
  busy,
  canLabel,
  handlers,
  container,
}: {
  rows: HistoryRow[];
  entries: Entry[];
  busy: boolean;
  canLabel: boolean;
  handlers: HistoryTreeHandlers;
  container: RefObject<HTMLDivElement | null>;
}) {
  const pointed = useRef<HTMLElement>(null);
  const [menu, setMenu] = useState<{ entry: Entry; item: HTMLElement; atItem: boolean }>();
  const [open, setOpen] = useState(false);

  function openMenu(item: HTMLElement | null, atItem: boolean) {
    const entry = entries.find((candidate) => candidate.id === item?.dataset.entryId);
    if (!item || !entry) return;
    setMenu({ entry, item, atItem });
    setOpen(true);
  }

  useLayoutEffect(() => {
    // Primer's TreeView takes no extra attributes. Its items inherit this from the tree.
    container.current?.querySelector('[role="tree"]')?.setAttribute("aria-disabled", String(busy));
  }, [busy, container]);

  return (
    <ContextMenu.Root
      open={open}
      disabled={busy}
      onOpenChange={(next, details) => {
        if (next) openMenu(pointed.current, false);
        else if (!(details.reason === "escape-key" && cancelIgnoredEscape(details))) setOpen(false);
      }}
    >
      <ContextMenu.Trigger
        ref={container}
        className="max-h-[50vh] overflow-auto"
        onPointerDownCapture={(event) => {
          pointed.current = itemOf(event.target);
        }}
        onContextMenuCapture={(event) => {
          pointed.current = itemOf(event.target);
          // Outside an entry the browser's own menu opens.
          if (pointed.current) pointed.current.focus();
          else event.stopPropagation();
        }}
        onKeyDownCapture={(event) => {
          const item = itemOf(event.target);
          if (!item || item !== event.target) return;
          if (
            (event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey)) &&
            !event.repeat &&
            !event.nativeEvent.isComposing &&
            event.nativeEvent.keyCode !== 229 &&
            !event.ctrlKey &&
            !event.altKey &&
            !event.metaKey
          ) {
            event.preventDefault();
            event.stopPropagation();
            if (busy) return;
            item.focus();
            openMenu(item, true);
          } else handlers.keys(event);
        }}
        onFocusCapture={(event) => {
          const id = itemOf(event.target)?.dataset.entryId;
          if (id !== undefined) handlers.focus(id);
        }}
      >
        <TreeView aria-label="Session history">
          {rows.map((row) => (
            <HistoryItem key={row.id} row={row} handlers={handlers} hasMenu={!busy} />
          ))}
        </TreeView>
      </ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Positioner anchor={menu?.atItem ? menu.item : undefined}>
          <ContextMenu.Popup
            aria-label={`Actions for ${menu?.entry.label}`}
            className="rounded-md border bg-popover p-1 text-popover-foreground shadow-md"
            finalFocus={() =>
              menu?.item.isConnected && !menu.item.closest("[hidden]") ? menu.item : false
            }
            onClick={(event) => event.stopPropagation()}
            // A menu key can report again after focus has moved here.
            onContextMenu={(event) => event.preventDefault()}
            onKeyDownCapture={activateMenuAccelerator}
            onKeyDown={(event) => event.stopPropagation()}
          >
            {menu && (
              <>
                {canLabel && (
                  <>
                    <ContextMenu.Item
                      className={menuItem}
                      data-accelerator="e"
                      onClick={() => handlers.action("edit", menu.entry.id)}
                    >
                      Edit label (E)
                    </ContextMenu.Item>
                    <ContextMenu.Item
                      className={menuItem}
                      data-accelerator="r"
                      disabled={!menu.entry.bookmark}
                      onClick={() => handlers.action("remove", menu.entry.id)}
                    >
                      Remove label (R)
                    </ContextMenu.Item>
                  </>
                )}
                <ContextMenu.Item
                  className={menuItem}
                  data-accelerator="c"
                  onClick={() => handlers.action("copy", menu.entry.id)}
                >
                  Copy text (C)
                </ContextMenu.Item>
                <ContextMenu.Item
                  className={menuItem}
                  data-accelerator="g"
                  onClick={() => handlers.action("select", menu.entry.id)}
                >
                  Go to entry (G)
                </ContextMenu.Item>
              </>
            )}
          </ContextMenu.Popup>
        </ContextMenu.Positioner>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
});
