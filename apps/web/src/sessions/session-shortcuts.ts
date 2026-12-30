import { useEffect, useRef } from "react";
import type { OpenConversation, SessionDiscovery, SessionVisit } from "contracts";
import { actionButtons } from "../action-shortcuts";
import { announceForeground } from "../feedback/foreground-announcement";
import { hasDesktop } from "../platform/desktop-detection";
import { sessionPathKey } from "./session-path";

type Shortcut =
  | { kind: "pin" }
  | { kind: "new" }
  | { kind: "focus" }
  | { kind: "focus-tabs" }
  | { kind: "toolbar" }
  | { kind: "tab" | "pinned" | "recent"; index: number };

function openModals() {
  return [
    ...document.querySelectorAll(
      '[role="dialog"], [role="alertdialog"], dialog[open], [role="menu"]',
    ),
  ].filter(
    (element) =>
      !element.closest(
        '[data-slot="toast-viewport"], [hidden], [inert], [aria-hidden="true"], [data-closed]',
      ),
  );
}

export function modalOpen() {
  return openModals().length > 0;
}

export function inTextField(target: HTMLElement) {
  return (
    target.matches(
      'textarea, input:not([type="checkbox"], [type="radio"], [type="range"], [type="button"])',
    ) || target.isContentEditable
  );
}

function dialogName(dialog: Element) {
  const labelled = dialog
    .getAttribute("aria-labelledby")
    ?.split(" ")
    .map((id) => document.getElementById(id)?.textContent ?? "")
    .join(" ");
  return (labelled || dialog.getAttribute("aria-label") || "").trim().replace(/[.?!:]+$/, "");
}

// Shortcuts that work with or without an open conversation.
export function useGlobalShortcuts(hasConversation: boolean) {
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const shortcut = preventShortcutDefault(event);
      if (
        shortcut?.kind === "focus" &&
        !event.repeat &&
        !document.getElementById("conversation-title")
      )
        announceForeground("The session tree is unavailable or empty.");
      if (shortcut?.kind === "toolbar" && !event.repeat)
        document.getElementById("main-menu-disclosure")?.focus();
      if (shortcut?.kind === "focus-tabs" && !event.repeat) {
        const selected = document.querySelector<HTMLElement>(
          '[role="tablist"][aria-label="Conversations"] [role="tab"][aria-selected="true"]',
        );
        if (selected) selected.focus();
        else announceForeground("There is no active conversation tab.");
      }
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, []);

  // Says why a message or session shortcut did nothing, so the key press is never silent.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.repeat || event.isComposing || event.keyCode === 229 || event.metaKey) return;
      const kind = sessionShortcutFor(event)?.kind;
      const session = kind === "tab" || kind === "pinned" || kind === "recent";
      const key = event.key.toLowerCase();
      const message =
        event.altKey &&
        !event.ctrlKey &&
        (event.shiftKey ? key === "c" : /^Digit[0-9]$/.test(event.code) || /^[0-9aucr]$/.test(key));
      if (!session && !message) return;
      const target = event.target instanceof HTMLElement ? event.target : undefined;
      if (message && target && target.id !== "conversation-draft" && inTextField(target)) return;
      // In dialogs and action sections, Alt+C means Cancel.
      const cancel = message && key === "c" && !event.shiftKey;
      const modals = openModals();
      if (modals.some((element) => element.getAttribute("role") === "menu")) {
        announceForeground("A menu is open. Press Escape to use this shortcut.");
      } else if (modals.length) {
        const dialog = modals.at(-1)!;
        const section = target?.closest("[data-action-shortcuts]");
        const scope = section && dialog.contains(section) ? section : dialog;
        if (cancel && actionButtons(scope, "Alt+C").length === 1) return;
        const name = dialogName(dialog) || "A dialog";
        announceForeground(`${name} is open. Close it to use this shortcut.`);
      } else if (message && !hasConversation) {
        if (cancel && target?.closest("[data-action-shortcuts]")) return;
        announceForeground("No conversation open.");
      }
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [hasConversation]);
}

export function openedSessionMessage(discovery: SessionDiscovery | undefined, sessionFile: string) {
  if (discovery?.type === "session-discovery") {
    const key = sessionPathKey(sessionFile);
    for (const directory of discovery.directories) {
      const session = directory.sessions.find((item) => sessionPathKey(item.path) === key);
      if (session) return `${session.name || session.firstMessage || "Untitled session"} opened.`;
    }
  }
  return "Session opened.";
}

export function sessionShortcutFor(event: KeyboardEvent): Shortcut | undefined {
  if (event.isComposing || event.keyCode === 229 || event.metaKey) return;
  const digit =
    /^Digit([0-9])$/.exec(event.code)?.[1] ?? (/^[0-9]$/.test(event.key) ? event.key : undefined);
  const index = digit === "0" ? 9 : digit === undefined ? undefined : Number(digit) - 1;
  if (event.altKey && !event.ctrlKey && !event.shiftKey) {
    if (event.key === "'" || event.code === "Quote") return { kind: "focus" };
    if (event.key === ";" || event.code === "Semicolon") return { kind: "focus-tabs" };
    if (event.key === "F9") return { kind: "toolbar" };
  }
  if (event.ctrlKey && !event.altKey && !event.shiftKey) {
    if (event.key.toLowerCase() === "p") return { kind: "pin" };
    if (index !== undefined) return { kind: "tab", index };
  }
  if (event.ctrlKey && event.shiftKey && !event.altKey && index !== undefined)
    return { kind: "pinned", index };
  // Browsers keep Ctrl+N for a new window, so browser clients use Alt+N.
  const desktop = hasDesktop();
  if (
    event.ctrlKey === desktop &&
    event.altKey !== desktop &&
    !event.shiftKey &&
    event.key.toLowerCase() === "n"
  )
    return { kind: "new" };
  if (event.altKey && event.shiftKey && !event.ctrlKey && index !== undefined) {
    return { kind: "recent", index };
  }
}

export function preventShortcutDefault(event: KeyboardEvent) {
  const shortcut = sessionShortcutFor(event);
  if (
    (shortcut?.kind === "focus" ||
      shortcut?.kind === "toolbar" ||
      shortcut?.kind === "focus-tabs") &&
    modalOpen()
  )
    return;
  if (shortcut) event.preventDefault();
  return shortcut;
}

export function useSessionShortcuts({
  pins,
  visits,
  currentFile,
  sessionId,
  canSwitch,
  switchReason,
  open,
  create,
  focusTree,
  tabs = [],
  activateTab,
}: {
  pins: SessionVisit[];
  visits?: SessionVisit[];
  currentFile?: string;
  sessionId?: string;
  canSwitch: boolean;
  switchReason: string;
  open: (target: OpenConversation) => void;
  create: () => void;
  focusTree?: () => boolean;
  tabs?: SessionVisit[];
  activateTab?: (target: SessionVisit) => void;
}) {
  const returnFocus = useRef<{
    sessionId: string;
    element: HTMLElement;
    messageId?: string;
  }>(undefined);
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const shortcut = preventShortcutDefault(event);
      // Global focus shortcuts also work without an open conversation.
      if (
        !shortcut ||
        shortcut.kind === "pin" ||
        shortcut.kind === "toolbar" ||
        shortcut.kind === "focus-tabs"
      )
        return;
      if (event.repeat || modalOpen()) return;
      if (shortcut.kind === "focus") {
        const tree = document.querySelector<HTMLElement>('[role="tree"][aria-label="Sessions"]');
        if (tree?.contains(document.activeElement)) {
          const remembered = returnFocus.current;
          returnFocus.current = undefined;
          const previous =
            remembered &&
            remembered.sessionId === sessionId &&
            remembered.element.isConnected &&
            !remembered.element.closest('[hidden], [inert], [aria-hidden="true"]') &&
            !remembered.element.matches(":disabled, [readonly]")
              ? remembered.element
              : undefined;
          const heading =
            remembered?.messageId !== undefined && remembered.sessionId === sessionId
              ? [...document.querySelectorAll<HTMLElement>("[data-message-heading]")].find(
                  (item) =>
                    item.dataset.messageHeading === remembered.messageId &&
                    !item.closest("[hidden]"),
                )
              : undefined;
          if (previous || heading) {
            (previous ?? heading)?.focus();
            return;
          }
          const editor = document.querySelector<HTMLTextAreaElement>("#conversation-draft");
          if (editor && !editor.disabled && !editor.readOnly && !editor.closest("[hidden]"))
            editor.focus();
          else announceForeground("Message editor is unavailable.");
        } else {
          const item =
            tree?.querySelector<HTMLElement>('[role="treeitem"][tabindex="0"]') ??
            tree?.querySelector<HTMLElement>('[role="treeitem"]');
          const active = document.activeElement;
          returnFocus.current =
            active instanceof HTMLElement &&
            active.closest('section[aria-labelledby="conversation-title"]') &&
            sessionId
              ? { sessionId, element: active, messageId: active.dataset.messageHeading }
              : undefined;
          if (item && !tree?.closest("[hidden]")) {
            item.focus();
          } else if (!focusTree?.())
            announceForeground("The session tree is unavailable or empty.");
        }
        return;
      }
      if (shortcut.kind === "new") {
        if (canSwitch) create();
        else announceForeground(switchReason);
        return;
      }
      const targets =
        shortcut.kind === "tab"
          ? tabs
          : shortcut.kind === "pinned"
            ? pins
            : visits?.filter(
                (visit) =>
                  !currentFile || sessionPathKey(visit.sessionFile) !== sessionPathKey(currentFile),
              );
      if (!targets) {
        announceForeground("Recent sessions are unavailable.");
        return;
      }
      const target = targets[shortcut.index];
      if (!target) {
        announceForeground(
          `No ${shortcut.kind === "tab" ? "tab" : shortcut.kind === "pinned" ? "pinned session" : "recent session"} in that slot.`,
        );
      } else if (
        currentFile &&
        sessionPathKey(target.sessionFile) === sessionPathKey(currentFile)
      ) {
        announceForeground("This session is already open.");
      } else if (!canSwitch) {
        announceForeground(switchReason);
      } else if (shortcut.kind === "tab" && activateTab) {
        activateTab(target);
      } else {
        open(target);
      }
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [
    pins,
    visits,
    currentFile,
    sessionId,
    canSwitch,
    switchReason,
    open,
    create,
    focusTree,
    tabs,
    activateTab,
  ]);
}
