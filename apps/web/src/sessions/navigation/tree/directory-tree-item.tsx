import { useId, type ReactNode } from "react";
import { ContextMenu } from "@base-ui/react/context-menu";
import { TreeView } from "@primer/react";
import { cancelIgnoredEscape } from "../../../escape-key";
import { activateMenuAccelerator } from "./session-menu";

function directoryLabel(cwd: string) {
  const trimmed = cwd.replace(/[\\/]+$/, "");
  if (!trimmed || /^[a-z]:$/i.test(trimmed) || /^[\\/]{2}[^\\/]+[\\/][^\\/]+$/.test(trimmed))
    return cwd;
  const name = trimmed.split(/[\\/]/).at(-1);
  return !name || name === cwd ? cwd : `${name} (${cwd})`;
}

export function DirectoryTreeItem({
  cwd,
  pinned,
  canManage,
  canOpen,
  onPin,
  onNewSession,
  children,
}: {
  cwd: string;
  pinned: boolean;
  canManage: boolean;
  canOpen: boolean;
  onPin?: () => void;
  onNewSession?: () => void;
  children: ReactNode;
}) {
  const descriptionId = useId();
  return (
    <ContextMenu.Root
      disabled={!(canManage && onPin) && !(canOpen && onNewSession)}
      onOpenChange={(open, details) => {
        if (!open && details.reason === "escape-key") cancelIgnoredEscape(details);
      }}
    >
      <ContextMenu.Trigger
        render={
          <TreeView.Item
            id={`cwd-${encodeURIComponent(cwd)}`}
            defaultExpanded
            onContextMenuCapture={(event) => {
              if ((canManage && onPin) || (canOpen && onNewSession)) event.currentTarget.focus();
            }}
            onKeyDownCapture={(event) => {
              if (
                onPin &&
                event.target === event.currentTarget &&
                !event.repeat &&
                !event.nativeEvent.isComposing &&
                event.nativeEvent.keyCode !== 229 &&
                event.key.toLowerCase() === "p" &&
                event.ctrlKey &&
                !event.altKey &&
                !event.metaKey &&
                !event.shiftKey
              ) {
                event.preventDefault();
                event.stopPropagation();
                if (canManage) onPin();
              }
            }}
          >
            {directoryLabel(cwd)}
            {children}
          </TreeView.Item>
        }
      />
      {(onPin || onNewSession) && (
        <ContextMenu.Portal>
          <ContextMenu.Positioner>
            <ContextMenu.Popup
              aria-label={`Actions for ${cwd}`}
              aria-describedby={descriptionId}
              className="rounded-md border bg-popover p-1 text-popover-foreground shadow-md"
              onClick={(event) => event.stopPropagation()}
              onKeyDownCapture={activateMenuAccelerator}
              onKeyDown={(event) => event.stopPropagation()}
            >
              <div id={descriptionId} role="presentation">
                Parenthesized shortcuts apply in the session tree.
              </div>
              {onNewSession && (
                <ContextMenu.Item
                  className="cursor-default rounded-sm px-3 py-2 outline-none focus:bg-accent focus:text-accent-foreground"
                  data-accelerator="n"
                  aria-keyshortcuts="N"
                  disabled={!canOpen}
                  onClick={onNewSession}
                >
                  New session here <span>N</span>
                </ContextMenu.Item>
              )}
              {onPin && (
                <ContextMenu.Item
                  className="cursor-default rounded-sm px-3 py-2 outline-none focus:bg-accent focus:text-accent-foreground"
                  data-accelerator="p"
                  aria-keyshortcuts="P"
                  disabled={!canManage}
                  onClick={onPin}
                >
                  {pinned ? "Unpin directory" : "Pin directory"}... <span>P, (Ctrl+P)</span>
                </ContextMenu.Item>
              )}
            </ContextMenu.Popup>
          </ContextMenu.Positioner>
        </ContextMenu.Portal>
      )}
    </ContextMenu.Root>
  );
}
