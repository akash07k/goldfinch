import { memo, useLayoutEffect, useRef, useState, type FocusEvent } from "react";
import { TreeView } from "@primer/react";
import type { ConversationState, SessionDiscovery } from "contracts";
import { announceForeground } from "../../../feedback/foreground-announcement";
import type { DeletionTarget } from "../../recovery/session-delete";
import { sessionPathKey as pathKey } from "../../session-path";
import { DirectoryTreeItem } from "./directory-tree-item";
import { deletionFinalFocus, visible } from "./session-tree-focus";
import { SessionTreeItem } from "./session-tree-item";
import { SessionTreeMenu, type TreeMenu, type TreeRow } from "./session-tree-menu";
import { renderSessionThreads } from "./session-threads";

type Directory = Extract<SessionDiscovery, { type: "session-discovery" }>["directories"][number] & {
  recent: string[];
};
type Session = Directory["sessions"][number];

export type SessionListActions = {
  open: (cwd: string, sessionFile: string) => void;
  openInNewTab: (cwd: string, sessionFile: string) => void;
  openHistory: (cwd: string, sessionFile: string) => void;
  newSession: (cwd: string) => void;
  pinDirectory: (cwd: string, pinned: boolean) => void;
  pinSession: (target: DeletionTarget, pinned: boolean, itemId: string) => void;
  movePin: (target: DeletionTarget, direction: "up" | "down", itemId: string) => void;
  rename: (cwd: string, sessionFile: string, name: string) => void;
  delete: (target: DeletionTarget, itemId: string) => void;
};

const pageSize = 100;

/** Memoized so a streaming reply or a keystroke does not redraw every saved session. */
export const SessionList = memo(function SessionList({
  directories,
  searchTerm,
  background,
  pins,
  pinnedDirectories,
  currentFile,
  canOpen,
  canManage,
  pinSaving,
  showPaths,
  hasHistory,
  hasOpenInNewTab,
  hasNewSession,
  hasNavigation,
  actions,
}: {
  directories: Directory[];
  searchTerm: string;
  background?: ConversationState["background"];
  pins: { sessionFile: string }[];
  pinnedDirectories: string[];
  currentFile?: string;
  canOpen: boolean;
  canManage: boolean;
  pinSaving: boolean;
  showPaths: boolean;
  hasHistory: boolean;
  hasOpenInNewTab: boolean;
  hasNewSession: boolean;
  hasNavigation: boolean;
  actions: SessionListActions;
}) {
  const [limits, setLimits] = useState<Record<string, number>>({});
  const expanded = useRef<{ groupId: string; shown: Set<string> }>(undefined);
  const focused = useRef<{ row: Element; groupId?: string }>(undefined);

  useLayoutEffect(() => {
    const request = expanded.current;
    if (!request) return;
    expanded.current = undefined;
    const group = document.getElementById(request.groupId);
    const rows = [...(group?.querySelectorAll<HTMLElement>("[data-session-file]") ?? [])];
    // Without a new row, they are all inside a collapsed thread: the last visible row.
    (rows.find((item) => !request.shown.has(item.id)) ?? rows.at(-1))?.focus();
  }, [limits]);

  // A new session can push the focused row past the limit, and a rename can take it out of the
  // search results. Either drops focus to the page.
  useLayoutEffect(() => {
    const last = focused.current;
    if (!last || last.row.isConnected) return;
    focused.current = undefined;
    if (document.activeElement !== document.body) return;
    const search = document.getElementById("search-sessions");
    (
      document.getElementById(`more-${last.groupId}`) ??
      document.querySelector<HTMLElement>('[role="tree"] [data-session-file]') ??
      (search && visible(search) ? search : deletionFinalFocus())
    )?.focus();
  }, [directories]);

  // Closed nodes while browsing ("") and for the current search, which starts with all open.
  const [closed, setClosed] = useState<Record<string, ReadonlySet<string>>>({});
  function expansion(id: string) {
    return {
      expanded: !closed[searchTerm]?.has(id),
      onExpandedChange: (open: boolean) =>
        setClosed((current) => {
          const ids = new Set(current[searchTerm]);
          if (open) ids.delete(id);
          else ids.add(id);
          return { "": current[""] ?? new Set(), [searchTerm]: ids };
        }),
    };
  }

  function trackFocus(event: FocusEvent) {
    const row = event.target.closest("[data-session-file]");
    focused.current = row
      ? {
          row,
          groupId: row.parentElement?.closest('[role="treeitem"]:not([data-session-file])')?.id,
        }
      : undefined;
  }

  function showMore(groupId: string) {
    const items = document
      .getElementById(groupId)
      ?.querySelectorAll<HTMLElement>("[data-session-file]");
    expanded.current = { groupId, shown: new Set([...(items ?? [])].map((item) => item.id)) };
    setLimits((current) => ({ ...current, [groupId]: (current[groupId] ?? pageSize) + pageSize }));
  }

  const pinIndexOf = (path: string) =>
    pins.findIndex((pin) => pathKey(pin.sessionFile) === pathKey(path));
  const directoryPinned = (cwd: string) =>
    pinnedDirectories.some((entry) => pathKey(entry) === pathKey(cwd));

  function sessionRow(cwd: string, session: Session, itemId: string) {
    const target: DeletionTarget = {
      cwd,
      sessionFile: session.path,
      sessionId: session.id,
      label: session.name || session.firstMessage || "Untitled session",
    };
    const retained = background?.find(
      (entry) => entry.sessionFile && pathKey(entry.sessionFile) === pathKey(session.path),
    );
    const pinIndex = pinIndexOf(session.path);
    const starting = retained?.status === "starting";
    return {
      target,
      pinIndex,
      waiting: Boolean(retained?.waiting),
      starting,
      canOpen: canOpen && !starting,
      canManage: canManage && !starting,
      pin: hasNavigation
        ? () => {
            if (pinIndex < 0 && session.messageCount === 0) {
              announceForeground("Only sessions with saved messages can be pinned.");
              return;
            }
            actions.pinSession(target, pinIndex < 0, itemId);
          }
        : undefined,
      move: hasNavigation
        ? (direction: "up" | "down") => actions.movePin(target, direction, itemId)
        : undefined,
      open: () => actions.open(cwd, session.path),
      openHistory: hasHistory ? () => actions.openHistory(cwd, session.path) : undefined,
      rename: () => actions.rename(cwd, session.path, session.name ?? ""),
      remove: () => actions.delete(target, itemId),
    };
  }

  function directoryActions(cwd: string) {
    const pinned = directoryPinned(cwd);
    return {
      pinned,
      canManage: canManage && !pinSaving,
      pin: hasNavigation ? () => actions.pinDirectory(cwd, !pinned) : undefined,
      newSession: hasNewSession ? () => actions.newSession(cwd) : undefined,
    };
  }

  function menuFor({ cwd, sessionFile, itemId }: TreeRow): TreeMenu | undefined {
    const directory = directories.find((entry) => entry.cwd === cwd);
    if (!directory) return undefined;
    if (!sessionFile) {
      const row = directoryActions(cwd);
      if (!(row.canManage && row.pin) && !(canOpen && row.newSession)) return undefined;
      const items: TreeMenu["items"] = [];
      if (row.newSession)
        items.push({
          accelerator: "n",
          text: "New session here",
          disabled: !canOpen,
          run: row.newSession,
        });
      if (row.pin)
        items.push({
          accelerator: "p",
          text: row.pinned ? "Unpin directory" : "Pin directory",
          disabled: !row.canManage,
          run: row.pin,
        });
      return { label: `Actions for ${cwd}`, items };
    }
    const session = directory.sessions.find(
      (entry) => pathKey(entry.path) === pathKey(sessionFile),
    );
    if (!session) return undefined;
    const row = sessionRow(cwd, session, itemId);
    if (!row.canManage && !(row.canOpen && (row.openHistory || hasOpenInNewTab))) return undefined;
    const { pinIndex, move } = row;
    const busy = !row.canManage || pinSaving;
    const items: TreeMenu["items"] = [];
    if (hasOpenInNewTab)
      items.push({
        accelerator: "t",
        text: "Open in new tab",
        disabled: !row.canOpen,
        run: () => actions.openInNewTab(cwd, session.path),
      });
    if (row.openHistory)
      items.push({
        accelerator: "h",
        text: "Session history...",
        disabled: !row.canOpen,
        run: row.openHistory,
      });
    if (row.pin)
      items.push({
        accelerator: "p",
        text: pinIndex >= 0 ? "Unpin session" : "Pin session",
        disabled: busy || (session.messageCount === 0 && pinIndex < 0),
        run: row.pin,
      });
    if (pinIndex >= 0 && move)
      items.push(
        {
          accelerator: "u",
          text: "Move pin up",
          disabled: busy || pinIndex === 0,
          run: () => move("up"),
        },
        {
          accelerator: "n",
          text: "Move pin down",
          disabled: busy || pinIndex === pins.length - 1,
          run: () => move("down"),
        },
      );
    items.push(
      {
        accelerator: "r",
        text: "Rename session...",
        disabled: !row.canManage,
        run: row.rename,
      },
      {
        accelerator: "d",
        text: "Delete session...",
        disabled: busy,
        run: row.remove,
      },
    );
    return { label: `Actions for ${row.target.label}`, items };
  }

  return (
    <SessionTreeMenu menuFor={menuFor}>
      <div
        // Primer stops focus events from bubbling out of tree rows.
        onFocusCapture={trackFocus}
        onBlurCapture={(event) => {
          // Leaving the window keeps the row as the active element, so keep tracking it.
          if (document.activeElement !== event.target) focused.current = undefined;
        }}
      >
        <TreeView aria-label="Sessions">
          {directories.map((directory) => {
            const directoryRow = directoryActions(directory.cwd);
            return (
              <DirectoryTreeItem
                key={directory.cwd}
                cwd={directory.cwd}
                label={
                  directory.kind === "chat"
                    ? `Chat: ${directory.sessions[0]?.name || directory.sessions[0]?.firstMessage || "Untitled"}`
                    : undefined
                }
                pinned={directoryRow.pinned}
                canManage={directoryRow.canManage}
                hasMenu={Boolean(
                  (directoryRow.canManage && directoryRow.pin) ||
                    (canOpen && directoryRow.newSession),
                )}
                pinSaving={pinSaving}
                onPin={directoryRow.pin}
                {...expansion(`cwd-${encodeURIComponent(directory.cwd)}`)}
              >
                <TreeView.SubTree>
                  {[
                    {
                      id: "pinned",
                      label: "Pinned",
                      paths: directory.sessions
                        .filter((session) => directoryRow.pinned || pinIndexOf(session.path) >= 0)
                        .map((session) => session.path),
                    },
                    { id: "recent", label: "Recent", paths: directory.recent },
                    { id: "today", label: "Today", paths: directory.today },
                    { id: "yesterday", label: "Yesterday", paths: directory.yesterday },
                    { id: "last7Days", label: "Last 7 days", paths: directory.last7Days },
                    { id: "last15Days", label: "Last 15 days", paths: directory.last15Days },
                    { id: "last30Days", label: "Last 30 days", paths: directory.last30Days },
                    {
                      id: "all",
                      label: "All",
                      paths: directory.sessions.map((session) => session.path),
                    },
                  ].map((group) => {
                    const paths = new Set(group.paths.map((path) => pathKey(path)));
                    const sessions = directory.sessions.filter((s) => paths.has(pathKey(s.path)));
                    if (group.id === "pinned") {
                      const order = (path: string) => {
                        const index = pinIndexOf(path);
                        return index < 0 ? Infinity : index;
                      };
                      sessions.sort((first, second) => order(first.path) - order(second.path));
                    }
                    if (group.id === "recent")
                      sessions.sort(
                        (first, second) =>
                          group.paths.indexOf(first.path) - group.paths.indexOf(second.path),
                      );
                    if (sessions.length === 0) return null;
                    const groupId = `${group.id}-${encodeURIComponent(directory.cwd)}`;
                    const limit = limits[groupId] ?? pageSize;
                    const hidden = sessions.length - limit;
                    return (
                      <TreeView.Item key={group.id} id={groupId} {...expansion(groupId)}>
                        {group.label}
                        <TreeView.SubTree>
                          {renderSessionThreads(
                            sessions,
                            group.id === "all",
                            (session, children) => {
                              const itemId = `${group.id === "all" ? "" : `${group.id}-`}session-${encodeURIComponent(session.path)}`;
                              const row = sessionRow(directory.cwd, session, itemId);
                              return (
                                <SessionTreeItem
                                  key={session.path}
                                  id={itemId}
                                  sessionFile={session.path}
                                  label={row.target.label}
                                  modified={session.modified}
                                  messageCount={session.messageCount}
                                  showMetadata={group.id === "all"}
                                  showPath={showPaths}
                                  current={pathKey(session.path) === pathKey(currentFile ?? "")}
                                  waiting={row.waiting}
                                  starting={row.starting}
                                  canOpen={row.canOpen}
                                  canManage={row.canManage}
                                  hasMenu={Boolean(
                                    row.canManage ||
                                      (row.canOpen && (row.openHistory || hasOpenInNewTab)),
                                  )}
                                  pinSaving={pinSaving}
                                  pinIndex={row.pinIndex}
                                  onPin={row.pin}
                                  onOpen={row.open}
                                  onRename={row.rename}
                                  onDelete={row.remove}
                                  {...expansion(itemId)}
                                >
                                  {children}
                                </SessionTreeItem>
                              );
                            },
                            limit,
                          )}
                          {hidden > 0 && (
                            <TreeView.Item
                              id={`more-${groupId}`}
                              onSelect={() => showMore(groupId)}
                            >
                              {`Show more (${hidden} not shown)`}
                            </TreeView.Item>
                          )}
                        </TreeView.SubTree>
                      </TreeView.Item>
                    );
                  })}
                </TreeView.SubTree>
              </DirectoryTreeItem>
            );
          })}
        </TreeView>
      </div>
    </SessionTreeMenu>
  );
});
