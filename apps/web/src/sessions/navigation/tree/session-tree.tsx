import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import { Toolbar } from "@base-ui/react/toolbar";
import { TextInput, TreeView } from "@primer/react";
import type {
  ConversationState,
  NavigationAction,
  NavigationPreferences,
  SessionDiscovery,
  SessionVisit,
} from "contracts";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { toastForeground } from "../../../feedback/foreground-toast";
import { announceForeground } from "../../../feedback/foreground-announcement";
import { DirectoryTreeItem } from "./directory-tree-item";
import { SessionDelete, type DeletionTarget } from "../../recovery/session-delete";
import { renameSession } from "../session-discovery";
import { SessionTreeItem } from "./session-tree-item";
import { deletionFinalFocus, visible, type DeletionFocus } from "./session-tree-focus";
import { renderSessionThreads } from "./session-threads";
import { sessionPathKey as pathKey } from "../../session-path";
import { BackgroundSessionList } from "../background-session-list";
import { modalOpen } from "../../session-shortcuts";
import "@primer/primitives/dist/css/functional/themes/light.css";
import "@primer/primitives/dist/css/functional/themes/dark.css";

export function SessionTree({
  discovery,
  currentFile,
  background,
  canOpen,
  canManage,
  onOpen,
  onOpenHistory,
  onNewSession,
  onDeleted,
  navigation,
  onNavigation,
  visits,
  toolbarActions,
  controlRef,
}: {
  discovery: SessionDiscovery | undefined;
  currentFile?: string;
  background?: ConversationState["background"];
  canOpen: boolean;
  canManage: boolean;
  onOpen: (cwd: string, sessionFile: string) => void;
  onOpenHistory?: (cwd: string, sessionFile: string) => void;
  onNewSession?: (cwd: string) => void;
  onDeleted?: (target: DeletionTarget) => void;
  navigation?: NavigationPreferences;
  onNavigation?: (action: NavigationAction) => Promise<NavigationPreferences>;
  visits?: SessionVisit[];
  toolbarActions?: ReactNode;
  controlRef?: Ref<{
    search: () => boolean;
    rename: (cwd: string, sessionFile: string, value?: string) => boolean;
  }>;
}) {
  const [query, setQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [showPaths, setShowPaths] = useState(false);
  const [target, setTarget] = useState<{ cwd: string; sessionFile: string } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<DeletionTarget | null>(null);
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const nameInput = useRef<HTMLInputElement>(null);
  const [pinSaving, setPinSaving] = useState(false);
  const [pinError, setPinError] = useState("");
  const pinPending = useRef(false);
  const hadSearch = useRef(false);
  const tree = useRef<HTMLElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const searchToggle = useRef<HTMLButtonElement>(null);
  const focusSearch = useRef(false);
  const deletionFocus = useRef<DeletionFocus>(undefined);

  function beginDelete(target: DeletionTarget, origin: string) {
    const elements = tree.current?.querySelectorAll<HTMLElement>("[data-session-file]") ?? [];
    const items = [...elements].filter(visible);
    const index = items.findIndex((item) => item.id === origin);
    const others =
      index < 0 ? items : [...items.slice(index + 1), ...items.slice(0, index).reverse()];
    deletionFocus.current = {
      origin,
      others: others
        .filter((item) => pathKey(item.dataset.sessionFile ?? "") !== pathKey(target.sessionFile))
        .map((item) => item.id),
      deleted: false,
    };
    setDeleteTarget(target);
  }

  async function updatePins(action: NavigationAction, label?: string) {
    if (!onNavigation || !canManage || pinPending.current) return;
    pinPending.current = true;
    setPinSaving(true);
    setPinError("");
    let announcement: string | undefined;
    try {
      const saved = await onNavigation(action);
      if (label && action.kind === "session" && action.pinned) {
        const index = saved.pinnedSessions.findIndex(
          (pin) => pathKey(pin.sessionFile) === pathKey(action.sessionFile),
        );
        if (index < 0) throw new Error("Cannot confirm the saved session pin.");
        announcement =
          index < 10
            ? `Pinned: ${label}, to slot ${index + 1}`
            : `Pinned: ${label}; no shortcut assigned.`;
      } else if (label && action.kind !== "move") {
        announcement = `${label} ${action.pinned ? "pinned" : "unpinned"}.`;
      }
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : "Cannot update pins.";
      setPinError(message);
      toastForeground(`Cannot update pins: ${message}`, "error");
      return;
    } finally {
      pinPending.current = false;
      setPinSaving(false);
    }
    if (announcement) announceForeground(announcement);
  }

  async function saveName() {
    if (!target || !canManage || saving) return;
    setSaving(true);
    setError("");
    try {
      await renameSession({ ...target, name });
      setTarget(null);
      toastForeground("Session renamed.", "success");
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : "Cannot rename session.";
      setError(message);
      toastForeground(message, "error");
    } finally {
      setSaving(false);
    }
  }

  const snapshot = discovery?.type === "session-discovery" ? discovery : undefined;
  const term = query.trim().toLocaleLowerCase();
  const known = new Set(
    snapshot?.directories.flatMap((directory) =>
      directory.sessions.map((session) => pathKey(session.path)),
    ),
  );
  const otherOpen = (background ?? []).filter(
    (session) => session.sessionFile && !known.has(pathKey(session.sessionFile)),
  );
  const unlisted = otherOpen.filter((session) =>
    [session.name ?? "", session.cwd, session.sessionFile ?? ""].some((value) =>
      value.toLocaleLowerCase().includes(term),
    ),
  );
  const pins = navigation?.pinnedSessions ?? [];
  const directories = (snapshot?.directories ?? [])
    .map((directory) => ({
      ...directory,
      recent: (visits ?? [])
        .filter((visit) => pathKey(visit.cwd) === pathKey(directory.cwd))
        .map(
          (visit) =>
            directory.sessions.find(
              (session) => pathKey(session.path) === pathKey(visit.sessionFile),
            )?.path,
        )
        .filter((path): path is string => path !== undefined)
        .slice(0, 10),
      sessions: directory.sessions.filter((session) =>
        [directory.cwd, session.name ?? "", session.firstMessage, session.path].some((value) =>
          value.toLocaleLowerCase().includes(term),
        ),
      ),
    }))
    .filter((directory) => directory.sessions.length > 0);
  const count = directories.reduce((total, dir) => total + dir.sessions.length, unlisted.length);
  const searchAvailable = Boolean(snapshot || otherOpen.length);
  const searchStatus = count
    ? `${count} ${count === 1 ? "session" : "sessions"} found.`
    : "No sessions match the search.";
  const searchResult = useRef({ count, searchStatus });
  const openSearch = useCallback(() => {
    if (searchOpen) searchInput.current?.focus();
    else {
      focusSearch.current = true;
      setSearchOpen(true);
    }
  }, [searchOpen]);

  useImperativeHandle(controlRef, () => ({
    search() {
      if (!searchAvailable || modalOpen()) return false;
      openSearch();
      return true;
    },
    rename(cwd, sessionFile, value) {
      if (!canManage || modalOpen()) return false;
      const current = snapshot?.directories
        .flatMap((directory) => directory.sessions)
        .find((session) => pathKey(session.path) === pathKey(sessionFile));
      setName(value ?? current?.name ?? "");
      setError("");
      setTarget({ cwd, sessionFile });
      return true;
    },
  }));

  useLayoutEffect(() => {
    if (!searchAvailable) {
      focusSearch.current = false;
      if (
        document.activeElement === searchInput.current ||
        document.activeElement === searchToggle.current
      )
        (
          deletionFinalFocus() ??
          document.querySelector<HTMLElement>('section[aria-labelledby="conversation-title"]')
        )?.focus();
    }
    if (searchOpen && focusSearch.current) {
      focusSearch.current = false;
      searchInput.current?.focus();
    }
  });

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.keyCode === 229 ||
        !event.ctrlKey ||
        event.altKey ||
        event.shiftKey ||
        event.metaKey ||
        event.key.toLowerCase() !== "k" ||
        modalOpen()
      )
        return;
      event.preventDefault();
      if (event.repeat) return;
      if (!searchAvailable) {
        announceForeground("Session search is unavailable.");
      } else openSearch();
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [searchAvailable, openSearch]);

  useEffect(() => {
    searchResult.current = { count, searchStatus };
  }, [count, searchStatus]);

  useEffect(() => {
    const active = Boolean(query.trim());
    if (!searchAvailable || (!active && !hadSearch.current)) return;
    if (active) hadSearch.current = true;
    const timer = window.setTimeout(() => {
      const { count, searchStatus } = searchResult.current;
      const message = active
        ? searchStatus
        : `Search cleared. ${count} ${count === 1 ? "session" : "sessions"} shown.`;
      if (!active) hadSearch.current = false;
      announceForeground(message);
    }, 500);
    return () => window.clearTimeout(timer);
  }, [searchAvailable, query]);

  return [
    <Toolbar.Root key="toolbar" aria-label="Session actions" className="flex flex-wrap gap-1">
      {toolbarActions}
      <Toolbar.Button
        render={<Button type="button" />}
        ref={searchToggle}
        disabled={!searchAvailable}
        focusableWhenDisabled={false}
        aria-controls="session-search"
        aria-expanded={searchOpen}
        aria-keyshortcuts="Control+K"
        onClick={() => setSearchOpen((open) => !open)}
      >
        {term && !searchOpen ? "Search (filter active)" : "Search"}
      </Toolbar.Button>
      <Toolbar.Button
        render={<Button type="button" />}
        disabled={!snapshot && !otherOpen.length}
        focusableWhenDisabled={false}
        aria-pressed={showPaths}
        onClick={() => setShowPaths((show) => !show)}
      >
        Show session paths
      </Toolbar.Button>
    </Toolbar.Root>,
    <section
      key="tree"
      ref={tree}
      aria-labelledby="sessions-title"
      hidden={!snapshot && !otherOpen.length}
      data-color-mode="auto"
      data-light-theme="light"
      data-dark-theme="dark"
    >
      <p id="sessions-title">Sessions</p>
      {pinError && <p>Cannot update pins: {pinError}</p>}
      {snapshot?.errors.some((error) => error.kind === "external-change") && (
        <div>
          <p>Some open session files changed or are unavailable:</p>
          <ul>
            {snapshot.errors
              .filter((error) => error.kind === "external-change")
              .map((error) => (
                <li key={error.path}>
                  {error.path}: {error.message}
                </li>
              ))}
          </ul>
        </div>
      )}
      <div id="session-search" role="search" aria-label="Search sessions" hidden={!searchOpen}>
        <Field>
          <FieldLabel htmlFor="search-sessions">Search sessions</FieldLabel>
          <TextInput
            ref={searchInput}
            id="search-sessions"
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (
                event.key !== "Escape" ||
                event.altKey ||
                event.ctrlKey ||
                event.metaKey ||
                event.shiftKey ||
                event.nativeEvent.isComposing ||
                event.nativeEvent.keyCode === 229 ||
                event.defaultPrevented
              )
                return;
              event.preventDefault();
              if (query) setQuery("");
              else {
                setSearchOpen(false);
                searchToggle.current?.focus();
              }
            }}
          />
        </Field>
        {term && <p id="session-search-status">{searchStatus}</p>}
      </div>
      {directories.length === 0 ? (
        !term && !unlisted.length && <p>No saved sessions found.</p>
      ) : (
        <TreeView aria-label="Sessions">
          {directories.map((directory) => (
            <DirectoryTreeItem
              key={directory.cwd}
              cwd={directory.cwd}
              pinned={(navigation?.pinnedDirectories ?? []).some(
                (cwd) => pathKey(cwd) === pathKey(directory.cwd),
              )}
              canManage={canManage && !pinSaving}
              canOpen={canOpen}
              onNewSession={onNewSession ? () => onNewSession(directory.cwd) : undefined}
              onPin={
                onNavigation
                  ? () =>
                      void updatePins(
                        {
                          kind: "directory",
                          cwd: directory.cwd,
                          pinned: !(navigation?.pinnedDirectories ?? []).some(
                            (cwd) => pathKey(cwd) === pathKey(directory.cwd),
                          ),
                        },
                        directory.cwd,
                      )
                  : undefined
              }
            >
              <TreeView.SubTree>
                {[
                  {
                    id: "pinned",
                    label: "Pinned",
                    paths: directory.sessions
                      .filter(
                        (session) =>
                          (navigation?.pinnedDirectories ?? []).some(
                            (cwd) => pathKey(cwd) === pathKey(directory.cwd),
                          ) ||
                          pins.some((pin) => pathKey(pin.sessionFile) === pathKey(session.path)),
                      )
                      .map((session) => session.path),
                  },
                  {
                    id: "recent",
                    label: "Recent",
                    paths: directory.recent,
                  },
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
                    sessions.sort((first, second) => {
                      const index = (path: string) =>
                        pins.findIndex((pin) => pathKey(pin.sessionFile) === pathKey(path));
                      const a = index(first.path);
                      const b = index(second.path);
                      return (a < 0 ? Infinity : a) - (b < 0 ? Infinity : b);
                    });
                  }
                  if (group.id === "recent")
                    sessions.sort(
                      (first, second) =>
                        group.paths.indexOf(first.path) - group.paths.indexOf(second.path),
                    );
                  if (sessions.length === 0) return null;
                  return (
                    <TreeView.Item
                      key={group.id}
                      id={`${group.id}-${encodeURIComponent(directory.cwd)}`}
                      defaultExpanded
                    >
                      {group.label}
                      <TreeView.SubTree>
                        {renderSessionThreads(sessions, group.id === "all", (session, children) => {
                          const deletionTarget = {
                            cwd: directory.cwd,
                            sessionFile: session.path,
                            sessionId: session.id,
                            label: session.name || session.firstMessage || "Untitled session",
                          };
                          const retained = background?.find(
                            (entry) =>
                              entry.sessionFile &&
                              pathKey(entry.sessionFile) === pathKey(session.path),
                          );
                          const pinIndex = pins.findIndex(
                            (pin) => pathKey(pin.sessionFile) === pathKey(session.path),
                          );
                          const itemId = `${group.id === "all" ? "" : `${group.id}-`}session-${encodeURIComponent(session.path)}`;
                          return (
                            <SessionTreeItem
                              key={session.path}
                              id={itemId}
                              session={deletionTarget}
                              modified={session.modified}
                              messageCount={session.messageCount}
                              showMetadata={group.id === "all"}
                              showPath={showPaths}
                              current={pathKey(session.path) === pathKey(currentFile ?? "")}
                              waiting={Boolean(retained?.waiting)}
                              canOpen={canOpen && retained?.status !== "starting"}
                              canManage={canManage && retained?.status !== "starting"}
                              pinSaving={pinSaving}
                              pinIndex={pinIndex}
                              pinCount={pins.length}
                              pinEligible={session.messageCount > 0}
                              onPin={
                                onNavigation
                                  ? () => {
                                      if (pinIndex < 0 && session.messageCount === 0) {
                                        announceForeground(
                                          "Only sessions with saved messages can be pinned.",
                                        );
                                        return;
                                      }
                                      void updatePins(
                                        {
                                          kind: "session",
                                          cwd: directory.cwd,
                                          sessionFile: session.path,
                                          pinned: pinIndex < 0,
                                        },
                                        deletionTarget.label,
                                      );
                                    }
                                  : undefined
                              }
                              onMove={
                                onNavigation
                                  ? (direction) =>
                                      void updatePins({
                                        kind: "move",
                                        sessionFile: session.path,
                                        direction,
                                      })
                                  : undefined
                              }
                              onOpen={() => onOpen(directory.cwd, session.path)}
                              onOpenHistory={
                                onOpenHistory
                                  ? () => onOpenHistory(directory.cwd, session.path)
                                  : undefined
                              }
                              onRename={() => {
                                setName(session.name ?? "");
                                setError("");
                                setTarget({ cwd: directory.cwd, sessionFile: session.path });
                              }}
                              onDelete={() => beginDelete(deletionTarget, itemId)}
                            >
                              {children}
                            </SessionTreeItem>
                          );
                        })}
                      </TreeView.SubTree>
                    </TreeView.Item>
                  );
                })}
              </TreeView.SubTree>
            </DirectoryTreeItem>
          ))}
        </TreeView>
      )}
      <BackgroundSessionList
        sessions={unlisted}
        canOpen={canOpen}
        showPaths={showPaths}
        onOpen={onOpen}
      />
      <SessionDelete
        target={deleteTarget}
        canManage={canManage}
        onClose={() => setDeleteTarget(null)}
        onDeleted={(deleted) => {
          if (deletionFocus.current) deletionFocus.current.deleted = true;
          onDeleted?.(deleted);
        }}
        finalFocus={() => deletionFinalFocus(deletionFocus.current)}
      />
      <Dialog open={target !== null} onOpenChange={(open) => !open && !saving && setTarget(null)}>
        <DialogContent initialFocus={nameInput} showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>Rename session</DialogTitle>
            <DialogDescription>Leave the name empty to use the first message.</DialogDescription>
          </DialogHeader>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void saveName();
            }}
          >
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="session-name">Session name</FieldLabel>
                <TextInput
                  ref={nameInput}
                  id="session-name"
                  value={name}
                  disabled={saving}
                  onChange={(event) => setName(event.currentTarget.value)}
                />
              </Field>
              {!canManage && <p>Reconnect before renaming this session.</p>}
              {error && <p>{error}</p>}
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  aria-keyshortcuts="Alt+C"
                  disabled={saving}
                  onClick={() => setTarget(null)}
                >
                  Cancel
                </Button>
                <Button type="submit" disabled={!canManage || saving}>
                  {saving ? "Saving..." : "Save"}
                </Button>
              </DialogFooter>
            </FieldGroup>
          </form>
        </DialogContent>
      </Dialog>
    </section>,
  ];
}
