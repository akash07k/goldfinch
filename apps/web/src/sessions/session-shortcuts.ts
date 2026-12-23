import { useEffect, useRef } from "react";
import type { OpenConversation, SessionDiscovery, SessionVisit } from "contracts";
import { announceForeground } from "../feedback/foreground-announcement";
import { hasDesktop } from "../platform/desktop-detection";
import { sessionPathKey } from "./session-path";

type Shortcut =
  | { kind: "pin" }
  | { kind: "new" }
  | { kind: "focus" }
  | { kind: "toolbar" }
  | { kind: "pinned" | "recent"; index: number };

export function modalOpen() {
  return [
    ...document.querySelectorAll(
      '[role="dialog"], [role="alertdialog"], dialog[open], [role="menu"]',
    ),
  ].some(
    (element) =>
      !element.closest(
        '[data-slot="toast-viewport"], [hidden], [inert], [aria-hidden="true"], [data-closed]',
      ),
  );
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
    if (event.key === ";" || event.code === "Semicolon") return { kind: "toolbar" };
  }
  if (event.ctrlKey && !event.altKey && !event.shiftKey) {
    if (event.key.toLowerCase() === "p") return { kind: "pin" };
    if (index !== undefined) return { kind: "pinned", index };
  }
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
  if ((shortcut?.kind === "focus" || shortcut?.kind === "toolbar") && modalOpen()) return;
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
}: {
  pins: SessionVisit[];
  visits?: SessionVisit[];
  currentFile?: string;
  sessionId?: string;
  canSwitch: boolean;
  switchReason: string;
  open: (target: OpenConversation) => void;
  create: () => void;
}) {
  const returnHeading = useRef<{ sessionId: string; messageId: string }>(undefined);
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const shortcut = preventShortcutDefault(event);
      // App handles "toolbar", which also works with no conversation open.
      if (!shortcut || shortcut.kind === "pin" || shortcut.kind === "toolbar") return;
      if (event.repeat || modalOpen()) return;
      if (shortcut.kind === "focus") {
        const tree = document.querySelector<HTMLElement>('[role="tree"][aria-label="Sessions"]');
        if (tree?.contains(document.activeElement)) {
          const remembered = returnHeading.current;
          returnHeading.current = undefined;
          const heading =
            remembered && remembered.sessionId === sessionId
              ? [...document.querySelectorAll<HTMLElement>("[data-message-heading]")].find(
                  (item) =>
                    item.dataset.messageHeading === remembered.messageId &&
                    !item.closest("[hidden]"),
                )
              : undefined;
          if (heading) {
            heading.focus();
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
          if (item && !tree?.closest("[hidden]")) {
            const active = document.activeElement;
            const messageId =
              active instanceof HTMLElement ? active.dataset.messageHeading : undefined;
            returnHeading.current =
              messageId !== undefined && sessionId ? { sessionId, messageId } : undefined;
            item.focus();
          } else announceForeground("The session tree is unavailable or empty.");
        }
        return;
      }
      if (shortcut.kind === "new") {
        if (canSwitch) create();
        else announceForeground(switchReason);
        return;
      }
      const targets =
        shortcut.kind === "pinned"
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
          `No ${shortcut.kind === "pinned" ? "pinned" : "recent"} session in that slot.`,
        );
      } else if (
        currentFile &&
        sessionPathKey(target.sessionFile) === sessionPathKey(currentFile)
      ) {
        announceForeground("This session is already open.");
      } else if (!canSwitch) {
        announceForeground(switchReason);
      } else {
        open(target);
      }
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [pins, visits, currentFile, sessionId, canSwitch, switchReason, open, create]);
}
