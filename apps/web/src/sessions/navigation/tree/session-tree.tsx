import {
  useCallback,
  useDeferredValue,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import { Toolbar } from "@base-ui/react/toolbar";
import { TextInput } from "@primer/react";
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
import { SessionDelete, type DeletionTarget } from "../../recovery/session-delete";
import { renameSession } from "../session-discovery";
import { SessionList, type SessionListActions } from "./session-list";
import {
  captureDeletionFocus,
  deletionFinalFocus,
  visible,
  type DeletionFocus,
} from "./session-tree-focus";
import { sessionPathKey as pathKey } from "../../session-path";
import { BackgroundSessionList } from "../background-session-list";
import { modalOpen } from "../../session-shortcuts";
import { isUnhandledEscape } from "../../../escape-key";
import "@primer/primitives/dist/css/functional/themes/light.css";
import "@primer/primitives/dist/css/functional/themes/dark.css";

const noPins: NavigationPreferences["pinnedSessions"] = [];
const noDirectories: string[] = [];

export function SessionTree({
  discovery,
  currentFile,
  background,
  canOpen,
  canManage,
  onOpen,
  onOpenInNewTab,
  onOpenHistory,
  onNewSession,
  onDeleted,
  navigation,
  onNavigation,
  visits,
  toolbarActions,
  controlRef,
  collapsible = false,
  showPaths: externalShowPaths,
  onShowPathsChange,
}: {
  discovery: SessionDiscovery | undefined;
  currentFile?: string;
  background?: ConversationState["background"];
  canOpen: boolean;
  canManage: boolean;
  onOpen: (cwd: string, sessionFile: string) => void;
  onOpenInNewTab?: (cwd: string, sessionFile: string) => void;
  onOpenHistory?: (cwd: string, sessionFile: string) => void;
  onNewSession?: (cwd: string) => void;
  onDeleted?: (target: DeletionTarget, unsaved: boolean) => void;
  navigation?: NavigationPreferences;
  onNavigation?: (action: NavigationAction) => Promise<NavigationPreferences>;
  visits?: SessionVisit[];
  toolbarActions?: ReactNode;
  collapsible?: boolean;
  showPaths?: boolean;
  onShowPathsChange?: (show: boolean) => void;
  controlRef?: Ref<{
    search: () => boolean;
    focus: () => boolean;
    rename: (cwd: string, sessionFile: string, value?: string) => boolean;
    delete: (target: DeletionTarget) => boolean;
  }>;
}) {
  const [query, setQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [expanded, setExpanded] = useState(!collapsible);
  const [localShowPaths, setLocalShowPaths] = useState(false);
  const showPaths = externalShowPaths ?? localShowPaths;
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
  const tree = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const searchToggle = useRef<HTMLButtonElement>(null);
  const focusSearch = useRef(false);
  const focusTree = useRef(false);
  const disclosure = useRef<HTMLButtonElement>(null);
  const contentsRef = useRef<HTMLDivElement>(null);
  const deletionFocus = useRef<DeletionFocus>(undefined);
  const pendingFocus = useRef<{ itemId: string; sessionFile: string }>(undefined);
  const pins = navigation?.pinnedSessions ?? noPins;

  function beginDelete(target: DeletionTarget, origin: string) {
    deletionFocus.current = captureDeletionFocus(tree.current, target.sessionFile, origin);
    setDeleteTarget(target);
  }

  async function updatePins(action: NavigationAction, label: string, itemId?: string) {
    if (!onNavigation || !canManage || pinPending.current) return;
    pinPending.current = true;
    setPinSaving(true);
    setPinError("");
    pendingFocus.current =
      itemId && action.kind !== "directory"
        ? { itemId, sessionFile: action.sessionFile }
        : undefined;
    let announcement: string | undefined;
    try {
      const saved = await onNavigation(action);
      const index =
        action.kind === "directory"
          ? -1
          : saved.pinnedSessions.findIndex(
              (pin) => pathKey(pin.sessionFile) === pathKey(action.sessionFile),
            );
      if (action.kind === "move") {
        if (index >= 0) announcement = `${label} moved to pin slot ${index + 1}.`;
      } else if (action.kind === "session" && action.pinned) {
        if (index < 0) throw new Error("Cannot confirm the saved session pin.");
        announcement =
          index < 10
            ? `Pinned: ${label}, to slot ${index + 1}`
            : `Pinned: ${label}; no shortcut assigned.`;
      } else {
        announcement = `${label} ${action.pinned ? "pinned" : "unpinned"}.`;
      }
    } catch (failure) {
      pendingFocus.current = undefined;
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
  const deferredTerm = useDeferredValue(term);
  const known = useMemo(
    () =>
      new Set(
        snapshot?.directories.flatMap((directory) =>
          directory.sessions.map((session) => pathKey(session.path)),
        ),
      ),
    [snapshot],
  );
  const otherOpen = (background ?? []).filter(
    (session) => session.sessionFile && !known.has(pathKey(session.sessionFile)),
  );
  const unlisted = otherOpen.filter((session) =>
    [session.name ?? "", session.cwd, session.sessionFile ?? ""].some((value) =>
      value.toLocaleLowerCase().includes(deferredTerm),
    ),
  );
  const directories = useMemo(
    () =>
      (snapshot?.directories ?? [])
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
              value.toLocaleLowerCase().includes(deferredTerm),
            ),
          ),
        }))
        .filter((directory) => directory.sessions.length > 0),
    [snapshot, deferredTerm, visits],
  );
  const count = directories.reduce((total, dir) => total + dir.sessions.length, unlisted.length);

  // The list is memoized, so it gets actions that never change and always call the latest handlers.
  const handlers: SessionListActions = {
    open: onOpen,
    openInNewTab: (cwd, sessionFile) => onOpenInNewTab?.(cwd, sessionFile),
    openHistory: (cwd, sessionFile) => onOpenHistory?.(cwd, sessionFile),
    newSession: (cwd) => onNewSession?.(cwd),
    pinDirectory: (cwd, pinned) => void updatePins({ kind: "directory", cwd, pinned }, cwd),
    pinSession: ({ cwd, sessionFile, label }, pinned, itemId) =>
      void updatePins({ kind: "session", cwd, sessionFile, pinned }, label, itemId),
    movePin: ({ sessionFile, label }, direction, itemId) =>
      void updatePins({ kind: "move", sessionFile, direction }, label, itemId),
    rename: (cwd, sessionFile, current) => {
      setName(current);
      setError("");
      setTarget({ cwd, sessionFile });
    },
    delete: beginDelete,
  };
  const latest = useRef(handlers);
  useLayoutEffect(() => {
    latest.current = handlers;
  });
  const [actions] = useState<SessionListActions>(() => ({
    open: (...args) => latest.current.open(...args),
    openInNewTab: (...args) => latest.current.openInNewTab(...args),
    openHistory: (...args) => latest.current.openHistory(...args),
    newSession: (...args) => latest.current.newSession(...args),
    pinDirectory: (...args) => latest.current.pinDirectory(...args),
    pinSession: (...args) => latest.current.pinSession(...args),
    movePin: (...args) => latest.current.movePin(...args),
    rename: (...args) => latest.current.rename(...args),
    delete: (...args) => latest.current.delete(...args),
  }));

  // A saved pin change can remove or move the row that had focus.
  useLayoutEffect(() => {
    const pending = pendingFocus.current;
    if (!pending) return;
    pendingFocus.current = undefined;
    if (document.activeElement && document.activeElement !== document.body) return;
    const rows = tree.current?.querySelectorAll<HTMLElement>("[data-session-file]") ?? [];
    const row = [document.getElementById(pending.itemId), ...rows].find(
      (item) =>
        item &&
        pathKey(item.dataset.sessionFile ?? "") === pathKey(pending.sessionFile) &&
        visible(item),
    );
    (row ?? deletionFinalFocus())?.focus();
  }, [pins]);
  const searchAvailable = Boolean(snapshot || otherOpen.length);
  const searchStatus = count
    ? `${count} ${count === 1 ? "session" : "sessions"} found.`
    : "No sessions match the search.";
  const searchResult = useRef({ count, searchStatus });
  const openSearch = useCallback(() => {
    if (searchOpen && expanded) searchInput.current?.focus();
    else {
      focusSearch.current = true;
      setSearchOpen(true);
      setExpanded(true);
    }
  }, [expanded, searchOpen]);

  useImperativeHandle(controlRef, () => ({
    search() {
      if (!searchAvailable || modalOpen()) return false;
      openSearch();
      return true;
    },
    focus() {
      if (!snapshot && !otherOpen.length) return false;
      const item =
        tree.current?.querySelector<HTMLElement>('[role="treeitem"][tabindex="0"]') ??
        tree.current?.querySelector<HTMLElement>('[role="treeitem"]');
      if (!item || (expanded && item.closest("[hidden]"))) return false;
      if (expanded) {
        item.focus();
        return true;
      }
      focusTree.current = true;
      setExpanded(true);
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
    delete(target) {
      if (!canManage || modalOpen()) return false;
      beginDelete(target, "conversation-draft");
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
    if (expanded && searchOpen && focusSearch.current) {
      focusSearch.current = false;
      searchInput.current?.focus();
    }
    if (expanded && focusTree.current) {
      focusTree.current = false;
      const item =
        tree.current?.querySelector<HTMLElement>('[role="treeitem"][tabindex="0"]') ??
        tree.current?.querySelector<HTMLElement>('[role="treeitem"]');
      if (item) item.focus();
      else announceForeground("The session tree is unavailable or empty.");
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

  const contents = [
    !collapsible && (
      <Toolbar.Root key="toolbar" aria-label="Session actions" className="flex flex-wrap gap-1">
        {toolbarActions}
        <Toolbar.Button
          render={<Button type="button" />}
          ref={searchToggle}
          disabled={!searchAvailable}
          aria-controls="session-search"
          aria-expanded={searchOpen}
          aria-keyshortcuts="Control+K"
          onClick={() => setSearchOpen((open) => !open)}
        >
          {term && !searchOpen ? "Search (filter active)" : "Search"}
        </Toolbar.Button>
        {!onShowPathsChange && (
          <Toolbar.Button
            render={<Button type="button" />}
            disabled={!snapshot && !otherOpen.length}
            aria-pressed={showPaths}
            onClick={() => setLocalShowPaths(!showPaths)}
          >
            Show session paths
          </Toolbar.Button>
        )}
      </Toolbar.Root>
    ),
    <div
      key="tree"
      ref={tree}
      hidden={!snapshot && !otherOpen.length}
      data-color-mode="auto"
      data-light-theme="light"
      data-dark-theme="dark"
    >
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
              if (event.defaultPrevented || !isUnhandledEscape(event.nativeEvent)) return;
              event.preventDefault();
              if (query) setQuery("");
              else {
                setSearchOpen(false);
                (searchToggle.current ?? disclosure.current)?.focus();
              }
            }}
          />
        </Field>
        {deferredTerm && <p id="session-search-status">{searchStatus}</p>}
      </div>
      {!directories.length &&
        !deferredTerm &&
        !unlisted.length &&
        // Unreadable storage is listed above; it does not mean there are no sessions.
        !snapshot?.errors.some((error) => error.kind === "storage-root") && (
          <p>No saved sessions found.</p>
        )}
      {/* Kept mounted so a search without matches does not reset the tree. */}
      <div hidden={!directories.length}>
        <SessionList
          directories={directories}
          searchTerm={deferredTerm}
          background={background}
          pins={pins}
          pinnedDirectories={navigation?.pinnedDirectories ?? noDirectories}
          currentFile={currentFile}
          canOpen={canOpen}
          canManage={canManage}
          pinSaving={pinSaving}
          showPaths={showPaths}
          hasHistory={Boolean(onOpenHistory)}
          hasOpenInNewTab={Boolean(onOpenInNewTab)}
          hasNewSession={Boolean(onNewSession)}
          hasNavigation={Boolean(onNavigation)}
          actions={actions}
        />
      </div>
      <BackgroundSessionList
        sessions={unlisted}
        canOpen={canOpen}
        showPaths={showPaths}
        onOpen={onOpen}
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
                  readOnly={saving}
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
                <Button type="submit" aria-keyshortcuts="Alt+S" disabled={!canManage || saving}>
                  {saving ? "Saving..." : "Save"}
                </Button>
              </DialogFooter>
            </FieldGroup>
          </form>
        </DialogContent>
      </Dialog>
    </div>,
    <SessionDelete
      key="deletion"
      target={deleteTarget}
      canManage={canManage}
      onClose={() => setDeleteTarget(null)}
      onDeleted={(deleted, unsaved) => {
        if (deletionFocus.current) deletionFocus.current.deleted = true;
        onDeleted?.(deleted, unsaved);
      }}
      finalFocus={() => deletionFinalFocus(deletionFocus.current)}
    />,
  ];
  return (
    <section aria-labelledby="sessions-title">
      <h2 id="sessions-title">Sessions</h2>
      {collapsible && (
        <Button
          ref={disclosure}
          id="sessions-disclosure"
          type="button"
          aria-expanded={expanded}
          aria-controls="sessions-content"
          onClick={() => {
            if (expanded && contentsRef.current?.contains(document.activeElement))
              disclosure.current?.focus();
            setExpanded((current) => !current);
          }}
        >
          <span aria-hidden="true">{expanded ? "▾ " : "▸ "}</span>Sessions
        </Button>
      )}
      {collapsible && term && !searchOpen && <p>Session filter active.</p>}
      <div id={collapsible ? "sessions-content" : undefined} ref={contentsRef} hidden={!expanded}>
        {contents}
      </div>
    </section>
  );
}
