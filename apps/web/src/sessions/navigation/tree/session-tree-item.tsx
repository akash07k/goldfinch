import { useId, type MouseEvent, type ReactNode } from "react";
import { ContextMenu } from "@base-ui/react/context-menu";
import { TreeView } from "@primer/react";
import { PencilIcon, Trash2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cancelIgnoredEscape } from "../../../escape-key";
import type { DeletionTarget } from "../../recovery/session-delete";
import { activateMenuAccelerator } from "./session-menu";
import { relativeMessageTime } from "../../../message-time";

export function SessionTreeItem({
  id,
  session,
  modified,
  messageCount,
  showMetadata,
  showPath,
  children,
  current,
  waiting,
  canOpen,
  canManage,
  pinSaving,
  onOpen,
  onOpenHistory,
  onRename,
  onDelete,
  pinIndex,
  pinCount,
  pinEligible,
  onPin,
  onMove,
}: {
  id: string;
  session: DeletionTarget;
  modified: string;
  messageCount: number;
  showMetadata: boolean;
  showPath: boolean;
  children?: ReactNode;
  current: boolean;
  waiting: boolean;
  canOpen: boolean;
  canManage: boolean;
  pinSaving: boolean;
  onOpen: () => void;
  onOpenHistory?: () => void;
  onRename: () => void;
  onDelete: () => void;
  pinIndex: number;
  pinCount: number;
  pinEligible: boolean;
  onPin?: () => void;
  onMove?: (direction: "up" | "down") => void;
}) {
  const descriptionId = useId();
  const action = (event: MouseEvent, callback: () => void) => {
    event.stopPropagation();
    event.currentTarget.closest<HTMLElement>('[role="treeitem"]')?.focus();
    callback();
  };
  return (
    <ContextMenu.Root
      disabled={!canManage && !(canOpen && onOpenHistory)}
      onOpenChange={(open, details) => {
        if (!open && details.reason === "escape-key") cancelIgnoredEscape(details);
      }}
    >
      <ContextMenu.Trigger
        render={
          <TreeView.Item
            id={id}
            data-session-file={session.sessionFile}
            defaultExpanded
            current={current}
            aria-disabled={!canOpen}
            onContextMenuCapture={(event) => {
              if (
                event.target instanceof Element &&
                event.target.closest('[role="treeitem"]') !== event.currentTarget
              )
                return;
              if (canManage || (canOpen && onOpenHistory)) {
                event.currentTarget.focus();
              } else {
                event.preventDefault();
                event.stopPropagation();
              }
            }}
            onKeyDownCapture={(event) => {
              if (
                event.target !== event.currentTarget ||
                event.repeat ||
                event.nativeEvent.isComposing ||
                event.nativeEvent.keyCode === 229
              )
                return;
              if (
                onPin &&
                event.key.toLowerCase() === "p" &&
                event.ctrlKey &&
                !event.shiftKey &&
                !event.altKey &&
                !event.metaKey
              ) {
                event.preventDefault();
                event.stopPropagation();
                if (canManage && !pinSaving) onPin();
                return;
              }
              if (!canManage) return;
              if (
                event.key === "Delete" &&
                !event.altKey &&
                !event.ctrlKey &&
                !event.metaKey &&
                !event.shiftKey
              ) {
                event.preventDefault();
                event.stopPropagation();
                if (!pinSaving) onDelete();
              } else if (
                !event.altKey &&
                !event.metaKey &&
                ((event.key === "F2" && !event.ctrlKey && !event.shiftKey) ||
                  (event.key.toLowerCase() === "u" && event.ctrlKey && event.shiftKey))
              ) {
                event.preventDefault();
                event.stopPropagation();
                onRename();
              }
            }}
            onSelect={() => {
              if (canOpen) onOpen();
            }}
          >
            {session.label}
            {showMetadata &&
              ` - ${messageCount} ${messageCount === 1 ? "message" : "messages"} - last active ${relativeMessageTime(Date.parse(modified))}`}
            {showPath && ` - path ${session.sessionFile}`}
            {waiting ? " - waiting for input" : ""}
            {pinIndex >= 0 && (pinIndex < 10 ? ` - pinned ${pinIndex + 1}` : " - pinned")}
            {canManage && (
              <TreeView.TrailingVisual>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  tabIndex={-1}
                  aria-label="Rename session"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={(event) => action(event, onRename)}
                >
                  <PencilIcon />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  tabIndex={-1}
                  aria-label="Delete session"
                  disabled={pinSaving}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={(event) => action(event, onDelete)}
                >
                  <Trash2Icon />
                </Button>
              </TreeView.TrailingVisual>
            )}
            {children}
          </TreeView.Item>
        }
      />
      <ContextMenu.Portal>
        <ContextMenu.Positioner>
          <ContextMenu.Popup
            aria-label={`Actions for ${session.label}`}
            aria-describedby={descriptionId}
            className="rounded-md border bg-popover p-1 text-popover-foreground shadow-md"
            onClick={(event) => event.stopPropagation()}
            onKeyDownCapture={activateMenuAccelerator}
            onKeyDown={(event) => event.stopPropagation()}
          >
            <div id={descriptionId} role="presentation">
              Parenthesized shortcuts apply in the session tree.
            </div>
            {onOpenHistory && (
              <ContextMenu.Item
                className="cursor-default rounded-sm px-3 py-2 outline-none focus:bg-accent focus:text-accent-foreground"
                data-accelerator="h"
                aria-keyshortcuts="H"
                disabled={!canOpen}
                onClick={onOpenHistory}
              >
                Session history... <span>H</span>
              </ContextMenu.Item>
            )}
            {onPin && (
              <ContextMenu.Item
                className="cursor-default rounded-sm px-3 py-2 outline-none focus:bg-accent focus:text-accent-foreground"
                data-accelerator="p"
                aria-keyshortcuts="P"
                disabled={!canManage || pinSaving || (!pinEligible && pinIndex < 0)}
                onClick={onPin}
              >
                {pinIndex >= 0 ? "Unpin session" : "Pin session"}... <span>P, (Ctrl+P)</span>
              </ContextMenu.Item>
            )}
            {pinIndex >= 0 && onMove && (
              <>
                <ContextMenu.Item
                  className="cursor-default rounded-sm px-3 py-2 outline-none focus:bg-accent focus:text-accent-foreground"
                  data-accelerator="u"
                  aria-keyshortcuts="U"
                  disabled={!canManage || pinSaving || pinIndex === 0}
                  onClick={() => onMove("up")}
                >
                  Move pin up... <span>U</span>
                </ContextMenu.Item>
                <ContextMenu.Item
                  className="cursor-default rounded-sm px-3 py-2 outline-none focus:bg-accent focus:text-accent-foreground"
                  data-accelerator="n"
                  aria-keyshortcuts="N"
                  disabled={!canManage || pinSaving || pinIndex === pinCount - 1}
                  onClick={() => onMove("down")}
                >
                  Move pin down... <span>N</span>
                </ContextMenu.Item>
              </>
            )}
            <ContextMenu.Item
              className="cursor-default rounded-sm px-3 py-2 outline-none focus:bg-accent focus:text-accent-foreground"
              data-accelerator="r"
              aria-keyshortcuts="R"
              disabled={!canManage}
              onClick={onRename}
            >
              Rename session... <span>R, (F2 or Ctrl+Shift+U)</span>
            </ContextMenu.Item>
            <ContextMenu.Item
              className="cursor-default rounded-sm px-3 py-2 outline-none focus:bg-accent focus:text-accent-foreground"
              data-accelerator="d"
              aria-keyshortcuts="D"
              disabled={!canManage || pinSaving}
              onClick={onDelete}
            >
              Delete session... <span>D, (Delete)</span>
            </ContextMenu.Item>
          </ContextMenu.Popup>
        </ContextMenu.Positioner>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}
