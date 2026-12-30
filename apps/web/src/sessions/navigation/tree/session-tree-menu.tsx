import { useRef, useState, type ReactNode } from "react";
import { ContextMenu } from "@base-ui/react/context-menu";
import { cancelIgnoredEscape } from "../../../escape-key";
import { announceForeground } from "../../../feedback/foreground-announcement";
import { activateMenuAccelerator } from "./session-menu";

export type TreeRow = { cwd: string; sessionFile?: string; itemId: string };
export type TreeMenu = {
  label: string;
  items: {
    accelerator: string;
    text: string;
    disabled: boolean;
    run: () => void;
  }[];
};

/** One context menu for the whole tree; a menu per row made large trees slow to redraw. */
export function SessionTreeMenu({
  menuFor,
  children,
}: {
  menuFor: (row: TreeRow) => TreeMenu | undefined;
  children: ReactNode;
}) {
  const [target, setTarget] = useState<TreeRow>();
  const [open, setOpen] = useState(false);
  const row = useRef<HTMLElement>(null);
  const menu = target && menuFor(target);
  // Close for good when the row loses its actions, so the menu does not reappear later.
  if (open && !menu) setOpen(false);
  return (
    <ContextMenu.Root
      open={open && Boolean(menu)}
      onOpenChange={(next, details) => {
        if (!next && details.reason === "escape-key" && cancelIgnoredEscape(details)) return;
        setOpen(next);
      }}
    >
      <ContextMenu.Trigger
        onContextMenuCapture={(event) => {
          const item =
            event.target instanceof Element
              ? event.target.closest<HTMLElement>('[role="treeitem"]')
              : null;
          const cwd = item?.dataset.sessionFile
            ? item.closest<HTMLElement>("[data-cwd]")?.dataset.cwd
            : item?.dataset.cwd;
          const next =
            item && cwd !== undefined
              ? { cwd, sessionFile: item.dataset.sessionFile, itemId: item.id }
              : undefined;
          if (item && next && menuFor(next)) {
            row.current = item;
            setTarget(next);
            item.focus();
            return;
          }
          event.stopPropagation();
          if (!item?.dataset.sessionFile) return;
          event.preventDefault();
          announceForeground("Session controls are unavailable.");
        }}
      >
        {children}
      </ContextMenu.Trigger>
      {menu && (
        <ContextMenu.Portal>
          <ContextMenu.Positioner>
            <ContextMenu.Popup
              aria-label={menu.label}
              className="rounded-md border bg-popover p-1 text-popover-foreground shadow-md"
              finalFocus={() => (row.current?.isConnected ? row.current : true)}
              onClick={(event) => event.stopPropagation()}
              // A menu key can report again after focus has moved here.
              onContextMenu={(event) => event.preventDefault()}
              onKeyDownCapture={activateMenuAccelerator}
              onKeyDown={(event) => event.stopPropagation()}
            >
              {menu.items.map((item) => (
                <ContextMenu.Item
                  key={item.accelerator}
                  className="cursor-default rounded-sm px-3 py-2 outline-none focus:bg-accent focus:text-accent-foreground"
                  data-accelerator={item.accelerator}
                  disabled={item.disabled}
                  onClick={item.run}
                >
                  {item.text} ({item.accelerator.toUpperCase()})
                </ContextMenu.Item>
              ))}
            </ContextMenu.Popup>
          </ContextMenu.Positioner>
        </ContextMenu.Portal>
      )}
    </ContextMenu.Root>
  );
}
