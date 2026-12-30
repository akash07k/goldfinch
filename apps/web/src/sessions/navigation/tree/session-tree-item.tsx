import type { ReactNode } from "react";
import { TreeView } from "@primer/react";
import { announceForeground } from "../../../feedback/foreground-announcement";
import { relativeMessageTime } from "../../../message-time";

export function SessionTreeItem({
  id,
  sessionFile,
  label,
  modified,
  messageCount,
  showMetadata,
  showPath,
  children,
  current,
  waiting,
  starting,
  canOpen,
  canManage,
  hasMenu,
  pinSaving,
  onOpen,
  onRename,
  onDelete,
  pinIndex,
  onPin,
  expanded,
  onExpandedChange,
}: {
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
  id: string;
  sessionFile: string;
  label: string;
  modified: string;
  messageCount: number;
  showMetadata: boolean;
  showPath: boolean;
  children?: ReactNode;
  current: boolean;
  waiting: boolean;
  starting: boolean;
  canOpen: boolean;
  canManage: boolean;
  hasMenu: boolean;
  pinSaving: boolean;
  onOpen: () => void;
  onRename: () => void;
  onDelete: () => void;
  pinIndex: number;
  onPin?: () => void;
}) {
  return (
    <TreeView.Item
      id={id}
      data-session-file={sessionFile}
      aria-haspopup={hasMenu ? "menu" : undefined}
      expanded={expanded}
      onExpandedChange={onExpandedChange}
      current={current}
      aria-disabled={!canOpen}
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
          if (!canManage) announceForeground("Session controls are unavailable.");
          else if (pinSaving) announceForeground("A pin change is still saving.");
          else onPin();
          return;
        }
        const remove =
          event.key === "Delete" &&
          !event.altKey &&
          !event.ctrlKey &&
          !event.metaKey &&
          !event.shiftKey;
        const rename =
          !event.altKey &&
          !event.metaKey &&
          ((event.key === "F2" && !event.ctrlKey && !event.shiftKey) ||
            (event.key.toLowerCase() === "u" && event.ctrlKey && event.shiftKey));
        if (!remove && !rename) return;
        event.preventDefault();
        event.stopPropagation();
        if (!canManage) announceForeground("Session controls are unavailable.");
        else if (rename) onRename();
        else if (pinSaving) announceForeground("A pin change is still saving.");
        else onDelete();
      }}
      onSelect={() => {
        if (canOpen) onOpen();
        else
          announceForeground(
            starting ? "This session is still starting." : "Sessions cannot be opened right now.",
          );
      }}
    >
      {label}
      {showMetadata &&
        ` - ${messageCount} ${messageCount === 1 ? "message" : "messages"} - last active ${relativeMessageTime(Date.parse(modified))}`}
      {showPath && ` - path ${sessionFile}`}
      {waiting ? " - waiting for input" : ""}
      {pinIndex >= 0 && (pinIndex < 10 ? ` - pinned ${pinIndex + 1}` : " - pinned")}
      {children}
    </TreeView.Item>
  );
}
