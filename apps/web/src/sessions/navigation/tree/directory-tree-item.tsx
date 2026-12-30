import type { ReactNode } from "react";
import { TreeView } from "@primer/react";
import { announceForeground } from "../../../feedback/foreground-announcement";

function directoryLabel(cwd: string) {
  const trimmed = cwd.replace(/[\\/]+$/, "");
  if (!trimmed || /^[a-z]:$/i.test(trimmed) || /^[\\/]{2}[^\\/]+[\\/][^\\/]+$/.test(trimmed))
    return cwd;
  const name = trimmed.split(/[\\/]/).at(-1);
  return !name || name === cwd ? cwd : `${name} (${cwd})`;
}

export function DirectoryTreeItem({
  cwd,
  label,
  pinned,
  canManage,
  hasMenu,
  pinSaving,
  onPin,
  expanded,
  onExpandedChange,
  children,
}: {
  cwd: string;
  label?: string;
  pinned: boolean;
  canManage: boolean;
  hasMenu: boolean;
  pinSaving: boolean;
  onPin?: () => void;
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
  children: ReactNode;
}) {
  return (
    <TreeView.Item
      id={`cwd-${encodeURIComponent(cwd)}`}
      data-cwd={cwd}
      aria-haspopup={hasMenu ? "menu" : undefined}
      expanded={expanded}
      onExpandedChange={onExpandedChange}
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
          else
            announceForeground(
              pinSaving ? "A pin change is still saving." : "Session controls are unavailable.",
            );
        }
      }}
    >
      {label ?? directoryLabel(cwd)}
      {pinned && " - pinned"}
      {children}
    </TreeView.Item>
  );
}
