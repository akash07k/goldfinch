import { useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import { Toolbar } from "@base-ui/react/toolbar";
import type { ComposerEditLatestKey, ComposerSendKey } from "contracts";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { hasDesktop, openBrowserTaskManager } from "./platform/platform";
import { toastForeground } from "./feedback/foreground-toast";
import { modalOpen } from "./sessions/session-shortcuts";

export function KeyboardShortcuts({
  sendKey,
  editLatestKey,
  controlRef,
  toolbar = false,
  hideTrigger = false,
}: {
  sendKey: ComposerSendKey;
  editLatestKey?: ComposerEditLatestKey;
  controlRef?: Ref<{ open: () => boolean }>;
  toolbar?: boolean;
  hideTrigger?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const returnFocus = useRef<HTMLElement>(null);

  useImperativeHandle(controlRef, () => ({
    open() {
      if (modalOpen()) return false;
      returnFocus.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : trigger.current;
      setOpen(true);
      return true;
    },
  }));

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (
        event.key === "Delete" &&
        event.altKey &&
        event.shiftKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.isComposing &&
        event.keyCode !== 229 &&
        !event.defaultPrevented &&
        hasDesktop() &&
        !modalOpen()
      ) {
        event.preventDefault();
        if (event.repeat) return;
        void openBrowserTaskManager().catch((error: unknown) => {
          const message =
            error instanceof Error
              ? error.message
              : typeof error === "string" && error
                ? error
                : "Cannot open browser task manager.";
          toastForeground(message, "error");
        });
        return;
      }
      if (
        event.key === "Escape" &&
        event.shiftKey &&
        !event.ctrlKey &&
        !event.altKey &&
        !event.metaKey &&
        !event.isComposing &&
        event.keyCode !== 229
      ) {
        event.preventDefault();
        return;
      }
      if (
        event.defaultPrevented ||
        event.repeat ||
        event.isComposing ||
        event.keyCode === 229 ||
        event.shiftKey ||
        event.altKey ||
        event.metaKey ||
        !event.ctrlKey ||
        (event.key !== "/" && event.code !== "Slash") ||
        modalOpen()
      )
        return;
      event.preventDefault();
      returnFocus.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : trigger.current;
      setOpen(true);
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, []);

  return (
    <>
      {!hideTrigger && (
        <Button
          render={toolbar ? <Toolbar.Button /> : undefined}
          ref={trigger}
          type="button"
          aria-keyshortcuts="Control+/"
          onClick={() => {
            returnFocus.current = trigger.current;
            setOpen(true);
          }}
        >
          Keyboard shortcuts
        </Button>
      )}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          initialFocus={title}
          finalFocus={returnFocus}
          showCloseButton={false}
          className="max-h-[calc(100vh-2rem)] overflow-y-auto"
        >
          <DialogHeader>
            <DialogTitle ref={title} tabIndex={-1}>
              Keyboard shortcuts
            </DialogTitle>
            <DialogDescription>Keyboard shortcuts for Goldfinch.</DialogDescription>
          </DialogHeader>
          <h3>General</h3>
          <ul>
            <li>Ctrl+/: open keyboard shortcuts.</li>
            <li>Alt+Shift+N: open or close notifications.</li>
            <li>Alt+Shift+O: open Connections.</li>
            <li>Ctrl+,: open Settings.</li>
            <li>Alt+I: open App Info.</li>
            <li>
              Alt+': expand the session tree and switch between it and the last focused conversation
              control or message heading.
            </li>
            <li>Alt+F9: move to the Menu button.</li>
            <li>Alt+;: move to the active conversation tab.</li>
            <li>
              Alt+B: browse for files or folders in the active dialog or focused action section.
            </li>
            <li>
              Alt+S: start the applicable action in the active dialog or focused action section.
            </li>
            <li>Alt+C: cancel the applicable action; otherwise move to the message editor.</li>
            {hasDesktop() && <li>Alt+Shift+G: show the running Goldfinch window.</li>}
            {hasDesktop() && <li>Alt+Shift+Delete: open browser task manager.</li>}
            {hasDesktop() && (
              <li>Alt+Ctrl+X: quit Goldfinch with its normal warnings and checks.</li>
            )}
          </ul>
          <h3>Sessions</h3>
          <ul>
            <li>
              Ctrl+1 through Ctrl+0: select a conversation tab; browsers may intercept these keys.
            </li>
            <li>Ctrl+Shift+1 through Ctrl+Shift+0: open an individually pinned session.</li>
            <li>Alt+Shift+1 through Alt+Shift+0: open a recently visited session.</li>
            <li>Ctrl+K: open session search and focus its field.</li>
            <li>
              {hasDesktop() ? "Ctrl+N" : "Alt+N"}: choose a working directory for a new session.
            </li>
            <li>Ctrl+P: pin or unpin the focused directory or session.</li>
            <li>F2 or Ctrl+Shift+U: rename the focused session.</li>
            <li>Delete: delete the focused session.</li>
            <li>
              Shift+F10 or Applications: open actions for the focused session or directory. In a
              pinned session&apos;s menu, U moves the pin up and N moves it down.
            </li>
            <li>Shift+Escape: stop active work.</li>
            <li>Ctrl+L: choose the session model.</li>
            <li>Alt+T: cycle the session thinking level.</li>
          </ul>
          <h3>Announcements and notifications</h3>
          <ul>
            <li>F4: announce session activity and queue counts.</li>
            <li>Alt+Shift+M: mute or unmute sounds for this run.</li>
            <li>Alt+Ctrl+M: mute or unmute automatic progress speech for this run.</li>
            <li>Shift+F4: announce model, thinking, and context usage.</li>
            <li>F9: repeat the latest foreground announcement or notification.</li>
            <li>Press F4, Shift+F4, or F9 twice within one second to read its details.</li>
            <li>While a dialog or menu is open, F9 repeats but F4 and Shift+F4 need it closed.</li>
            {hasDesktop() && (
              <li>Alt+Ctrl+F9: repeat the latest announcement from any application.</li>
            )}
            <li>F6: move to toast messages while one is showing; Shift+Tab returns.</li>
          </ul>
          <h3>Messages</h3>
          <ul>
            <li>
              Alt+1 through Alt+0: preview a recent message; press again to move to its heading.
            </li>
            <li>
              Alt+A: move to the latest assistant response; Alt+U: move to the latest user message.
            </li>
            <li>Alt+[ or Alt+]: move to the previous or next assistant response.</li>
            <li>Alt+R: open and move to the latest reasoning in the latest assistant response.</li>
            <li>Alt+Shift+C: copy only the latest message&apos;s text.</li>
            <li>In the transcript, Alt+Page Up or Alt+Page Down moves between message pages.</li>
          </ul>
          <h3>Session history</h3>
          <ul>
            <li>Alt+Shift+Up: browse the current session&apos;s history.</li>
            <li>Enter /tree in the composer to browse the current session&apos;s history.</li>
            <li>Shift+F10 or Applications: open actions for the focused history entry.</li>
            <li>Ctrl+C: copy the focused history entry&apos;s full text.</li>
            <li>
              Ctrl+Left and Ctrl+Right: move to the previous or next history entry with other
              branches.
            </li>
            <li>
              On a history entry, Ctrl+D shows the default filter, Ctrl+O cycles filters, and Ctrl+T
              (no tools; desktop app only), Ctrl+U (user messages), Ctrl+L (bookmarked) or Ctrl+A
              (all) selects that filter; pressing it again returns to Default.
            </li>
          </ul>
          <h3>Composer and questions</h3>
          <ul>
            <li>{sendKey === "enter" ? "Enter" : "Ctrl+Enter"}: send a message from the editor.</li>
            {sendKey === "ctrl-enter" && <li>Enter: insert a newline in the editor.</li>}
            <li>Shift+Enter: insert a newline in the editor.</li>
            <li>Alt+Enter: toggle and save the editor&apos;s send-key mode.</li>
            <li>Ctrl+Q: send a follow-up while busy or a message while idle.</li>
            <li>Alt+Q: recall queued messages to the draft.</li>
            <li>Ctrl+U: attach files.</li>
            <li>
              {editLatestKey === "ctrl-up"
                ? "Ctrl+Up: edit the latest user message on the current branch from an empty editor."
                : "Alt+Up: edit the latest user message on the current branch from the editor."}
            </li>
            <li>
              Enter (including Ctrl+Enter), Tab or Ctrl+Q: accept a highlighted composer suggestion;
              Escape dismisses it. Tab otherwise moves focus normally.
            </li>
            <li>Alt+/: answer pending questions in the current session.</li>
          </ul>
          <p>
            These shortcuts are available in Goldfinch; editing fields and dialogs limit some
            actions.
          </p>
          <DialogFooter>
            <Button type="button" onClick={() => setOpen(false)}>
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
