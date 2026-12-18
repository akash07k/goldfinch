import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from "react";
import { resolveReadingSettings, type ReadingSettings } from "contracts";
import { announceForeground } from "../feedback/foreground-announcement";
import { toastForeground } from "../feedback/foreground-toast";
import { messageTime, relativeMessageTime } from "../message-time";
import { modalOpen, sessionShortcutFor } from "../sessions/session-shortcuts";
import { writeClipboardText } from "../platform/clipboard";
import { handleActionShortcut } from "../action-shortcuts";
import type { TranscriptMessage } from "./data/transcript-messages";
import { spokenMarkdown } from "./spoken-markdown";

type PendingJump = {
  messageId: string;
  reasoningId?: string;
  focus: Element | null;
  loading: boolean;
};

function descriptor(message: TranscriptMessage, reading?: ReadingSettings) {
  const settings = resolveReadingSettings(reading);
  const text = message.parts
    .flatMap((part) =>
      part.type === "text"
        ? [spokenMarkdown(part.text, part.streaming)]
        : part.type === "shell"
          ? [part.command]
          : [],
    )
    .join(" ")
    .trim();
  const words = text ? text.split(/\s+/u) : [];
  const truncated = settings.previewMode === "words" && words.length > settings.previewWordLimit;
  const preview = truncated ? words.slice(0, settings.previewWordLimit).join(" ") : text;
  const sender = message.role === "user" ? "You" : message.role === "shell" ? "Shell" : "Assistant";
  let time = "";
  if (message.timestamp !== undefined) {
    if (settings.previewTime === "clock") {
      time = `, ${messageTime(message.timestamp)}`;
    } else {
      const now = Date.now();
      time = `, ${relativeMessageTime(message.timestamp, now)}`;
      const age = now - message.timestamp;
      const recent =
        settings.previewClockExcludeRecent &&
        age >= 0 &&
        age / 3_600_000 < settings.previewClockRecentHours;
      if (settings.previewClockWithRelative && !recent)
        time += `, ${messageTime(message.timestamp)}`;
    }
  }
  const count = truncated && settings.announceWordCount ? `, ${words.length} words` : "";
  const remainder = truncated
    ? `${/[.!?]$/u.test(preview) ? " " : ", "}${words.length - settings.previewWordLimit} words remaining`
    : "";
  const thinking = message.parts.some((part) => part.type === "thinking")
    ? ". Thinking included"
    : "";
  return `${sender}${time}${count}${preview ? `. ${preview}` : ". No message text"}${remainder}${thinking}.`;
}

export function useTranscriptShortcuts({
  messages,
  start,
  firstId,
  loadSize,
  reading,
  root,
  setFirstId,
  onCopyError,
}: {
  messages: TranscriptMessage[];
  start: number;
  firstId?: string;
  loadSize: number;
  reading?: ReadingSettings;
  root: RefObject<HTMLDivElement | null>;
  setFirstId: Dispatch<SetStateAction<string | undefined>>;
  onCopyError?: (message: string) => void;
}) {
  const latest = useRef({ messages, start, loadSize, reading });
  useLayoutEffect(() => {
    latest.current = { messages, start, loadSize, reading };
  }, [messages, start, loadSize, reading]);
  const previous = useRef<{ slot: number; messageId: string; time: number }>(undefined);
  const pendingRef = useRef<PendingJump>(undefined);
  const [pending, setPending] = useState<PendingJump>();

  useEffect(() => {
    let active = true;
    function cancel() {
      pendingRef.current = undefined;
      setPending(undefined);
    }
    function focusChanged(event: FocusEvent) {
      if (pendingRef.current && event.target !== pendingRef.current.focus) cancel();
    }
    function jump(message: TranscriptMessage, reasoningId?: string) {
      const index = latest.current.messages.findIndex((item) => item.id === message.id);
      const loading = index < latest.current.start;
      const next = { messageId: message.id, reasoningId, focus: document.activeElement, loading };
      pendingRef.current = next;
      setPending(next);
      if (loading) announceForeground("Loading older messages.");
    }
    function onKeyDown(event: KeyboardEvent) {
      const actionScope =
        event.target instanceof Element ? event.target.closest("[data-action-shortcuts]") : null;
      if (actionScope && !modalOpen() && handleActionShortcut(event, actionScope)) return;
      const sessionShortcut = sessionShortcutFor(event);
      if (sessionShortcut && sessionShortcut.kind !== "pin" && !event.repeat && !modalOpen()) {
        previous.current = undefined;
        cancel();
        return;
      }
      if (
        event.defaultPrevented ||
        event.repeat ||
        event.isComposing ||
        event.keyCode === 229 ||
        !event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        modalOpen()
      )
        return;
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        target.id !== "conversation-draft" &&
        (target.matches("input, textarea, select") || target.isContentEditable)
      )
        return;
      if (event.shiftKey) {
        if (event.key.toLowerCase() !== "c") return;
        event.preventDefault();
        previous.current = undefined;
        cancel();
        const message = latest.current.messages.at(-1);
        if (!message) {
          announceForeground("No message available to copy.");
          return;
        }
        const text = message.parts
          .flatMap((part) =>
            part.type === "text"
              ? [part.text]
              : part.type === "shell"
                ? [part.command, part.output]
                : [],
          )
          .join("\n\n");
        if (!text.trim()) {
          announceForeground("The latest message has no text to copy.");
          return;
        }
        async function copy() {
          try {
            if (!(await writeClipboardText(text))) return;
            if (active) announceForeground("Message text copied.");
          } catch (error) {
            const message = `Cannot copy message text: ${error instanceof Error ? error.message : String(error)}`;
            if (onCopyError) onCopyError(message);
            else toastForeground(message, "error");
          }
        }
        void copy();
        return;
      }
      const digit =
        /^Digit([0-9])$/.exec(event.code)?.[1] ??
        (/^[0-9]$/.test(event.key) ? event.key : undefined);
      const key = event.key.toLowerCase();
      if (digit === undefined && !["a", "u", "c", "r"].includes(key)) return;
      event.preventDefault();
      if (digit === undefined) {
        previous.current = undefined;
        cancel();
        if (key === "c") {
          const editor = document.querySelector<HTMLTextAreaElement>("#conversation-draft");
          if (editor && !editor.disabled && !editor.readOnly && !editor.closest("[hidden]"))
            editor.focus();
          else announceForeground("Message editor is unavailable.");
          return;
        }
        const role = key === "u" ? "user" : "assistant";
        const message = latest.current.messages.findLast((item) => item.role === role);
        if (!message) {
          announceForeground(`No ${role} message available.`);
          return;
        }
        if (key === "r") {
          const reasoning = message.parts.findLast((part) => part.type === "thinking");
          if (!reasoning) {
            announceForeground("No reasoning available in the latest assistant message.");
            return;
          }
          jump(message, reasoning.id);
        } else {
          jump(message);
        }
        return;
      }
      const slot = digit === "0" ? 9 : Number(digit) - 1;
      const now = performance.now();
      const last = previous.current;
      if (
        last?.slot === slot &&
        now - last.time <= resolveReadingSettings(latest.current.reading).doublePressIntervalMs
      ) {
        previous.current = undefined;
        const message = latest.current.messages.find((item) => item.id === last.messageId);
        if (!message) {
          cancel();
          announceForeground("The selected message is no longer available.");
          return;
        }
        jump(message);
        return;
      }
      cancel();
      const message = latest.current.messages.at(-1 - slot);
      if (!message) {
        previous.current = undefined;
        announceForeground("No message in that slot.");
        return;
      }
      previous.current = { slot, messageId: message.id, time: now };
      announceForeground(descriptor(message, latest.current.reading));
    }
    window.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("focusin", focusChanged, true);
    return () => {
      active = false;
      window.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("focusin", focusChanged, true);
    };
  }, [onCopyError]);

  useEffect(() => {
    if (!pending) return;
    const jump = pending;
    let refocusTimer: ReturnType<typeof setTimeout> | undefined;
    let revealFrame: number | undefined;
    const frame = window.requestAnimationFrame(() => {
      if (pendingRef.current !== pending) return;
      if (document.activeElement !== pending.focus || modalOpen()) {
        pendingRef.current = undefined;
        setPending(undefined);
        return;
      }
      const { messages: current, start: currentStart, loadSize: size } = latest.current;
      const target = current.findIndex((message) => message.id === pending.messageId);
      if (target < 0) {
        pendingRef.current = undefined;
        setPending(undefined);
        announceForeground("The selected message is no longer available.");
        return;
      }
      if (
        pending.reasoningId &&
        !current[target]?.parts.some(
          (part) => part.type === "thinking" && part.id === pending.reasoningId,
        )
      ) {
        pendingRef.current = undefined;
        setPending(undefined);
        announceForeground("The selected reasoning is no longer available.");
        return;
      }
      if (target < currentStart) {
        setFirstId(current[Math.max(target, currentStart - size)]?.id);
        return;
      }
      const item = [
        ...(root.current?.querySelectorAll<HTMLElement>("[data-message-id]") ?? []),
      ].find((element) => element.dataset.messageId === pending.messageId);
      const destination = pending.reasoningId
        ? [...(item?.querySelectorAll<HTMLButtonElement>("[data-reasoning-trigger]") ?? [])].find(
            (element) => element.dataset.reasoningTrigger === pending.reasoningId,
          )
        : item?.querySelector<HTMLElement>("[data-message-heading]");
      if (!destination) {
        pendingRef.current = undefined;
        setPending(undefined);
        announceForeground("Cannot open the selected message.");
        return;
      }
      const targetElement = destination;
      function finishJump() {
        if (pendingRef.current !== jump) return;
        if (document.activeElement !== jump.focus || modalOpen() || !targetElement.isConnected) {
          pendingRef.current = undefined;
          setPending(undefined);
          return;
        }
        if (jump.loading) announceForeground("Older messages loaded.");
        if (jump.reasoningId && targetElement.getAttribute("aria-expanded") === "false")
          targetElement.click();
        if (document.activeElement === targetElement) {
          targetElement.blur();
          // Give the screen reader time to observe the focus loss before refocusing.
          refocusTimer = setTimeout(() => {
            if (pendingRef.current !== jump) return;
            if (
              document.activeElement === document.body &&
              document.hasFocus() &&
              !modalOpen() &&
              targetElement.isConnected &&
              root.current?.contains(targetElement)
            )
              targetElement.focus();
            pendingRef.current = undefined;
            setPending(undefined);
          }, 100);
          return;
        }
        pendingRef.current = undefined;
        setPending(undefined);
        targetElement.focus();
      }
      const group = pending.reasoningId
        ? destination
            .closest("[data-activity-group]")
            ?.querySelector<HTMLButtonElement>("[data-activity-trigger]")
        : undefined;
      if (group?.getAttribute("aria-expanded") === "false") {
        group.click();
        revealFrame = window.requestAnimationFrame(finishJump);
      } else finishJump();
    });
    return () => {
      window.cancelAnimationFrame(frame);
      if (revealFrame !== undefined) window.cancelAnimationFrame(revealFrame);
      if (refocusTimer !== undefined) clearTimeout(refocusTimer);
    };
  }, [pending, firstId, root, setFirstId]);
}
