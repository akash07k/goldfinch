import type { ReactNode } from "react";
import { TreeView } from "@primer/react";

function directoryLabel(cwd: string) {
  const trimmed = cwd.replace(/[\\/]+$/, "");
  if (!trimmed || /^[a-z]:$/i.test(trimmed) || /^[\\/]{2}[^\\/]+[\\/][^\\/]+$/.test(trimmed))
    return cwd;
  const name = trimmed.split(/[\\/]/).at(-1);
  return !name || name === cwd ? cwd : `${name} (${cwd})`;
}

export function DirectoryTreeItem({
  cwd,
  canManage,
  onPin,
  children,
}: {
  cwd: string;
  canManage: boolean;
  onPin?: () => void;
  children: ReactNode;
}) {
  return (
    <TreeView.Item
      id={`cwd-${encodeURIComponent(cwd)}`}
      data-cwd={cwd}
      defaultExpanded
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
  );
}
