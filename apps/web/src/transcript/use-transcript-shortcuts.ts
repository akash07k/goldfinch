import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { resolveReadingSettings, type ReadingSettings } from "contracts";
import { announceForeground } from "../feedback/foreground-announcement";
import { toastForeground } from "../feedback/foreground-toast";
import { timeDescription } from "../message-time";
import { inTextField, modalOpen, sessionShortcutFor } from "../sessions/session-shortcuts";
import { writeClipboardText } from "../platform/clipboard";
import { handleActionShortcut } from "../action-shortcuts";
import type { TranscriptMessage } from "./data/transcript-messages";
import { spokenMarkdown } from "./spoken-markdown";

type PendingJump = {
  messageId: string;
  reasoningId?: string;
  segmentId?: string;
  focus: Element | null;
  loading: boolean;
};

function focusUnchanged(focus: Element | null) {
  return (
    document.activeElement === focus ||
    (focus instanceof HTMLElement &&
      !focus.isConnected &&
      document.activeElement === document.body &&
      document.hasFocus())
  );
}

export type TranscriptLookupRequest =
  | { kind: "slot"; slot: number }
  | { kind: "role"; role: "user" | "assistant" };
export type TranscriptLookupResult = {
  message: TranscriptMessage;
  reveal: (isCurrent: () => boolean) => Promise<boolean>;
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
  const time =
    message.timestamp === undefined ? "" : `, ${timeDescription(message.timestamp, reading)}`;
  const count = truncated && settings.announceWordCount ? `, ${words.length} words` : "";
  const left = words.length - settings.previewWordLimit;
  const remainder = truncated
    ? `${/[.!?]$/u.test(preview) ? " " : ", "}${left} ${left === 1 ? "word" : "words"} remaining`
    : "";
  const thinking = message.parts.some((part) => part.type === "thinking")
    ? ". Thinking included"
    : "";
  const extension = message.parts.some((part) => part.type === "text" && part.extension)
    ? ". Extension message included"
    : "";
  return `${sender}${time}${count}${preview ? `. ${preview}` : ". No message text"}${remainder}${thinking}${extension}.`;
}

export function useTranscriptShortcuts({
  messages,
  reading,
  root,
  onCopyError,
  shortcutMessages = messages,
  onLatest,
  lookup,
  onResponseBoundary,
}: {
  messages: TranscriptMessage[];
  shortcutMessages?: TranscriptMessage[];
  onLatest?: () => void;
  lookup?: (request: TranscriptLookupRequest) => Promise<TranscriptLookupResult | undefined>;
  reading?: ReadingSettings;
  root: RefObject<HTMLDivElement | null>;
  onCopyError?: (message: string) => void;
  onResponseBoundary?: (direction: "older" | "newer") => void;
}) {
  const latest = useRef({
    messages,
    shortcutMessages,
    reading,
    onLatest,
    lookup,
    onResponseBoundary,
  });
  useLayoutEffect(() => {
    latest.current = { messages, shortcutMessages, reading, onLatest, lookup, onResponseBoundary };
  }, [messages, shortcutMessages, reading, onLatest, lookup, onResponseBoundary]);
  const previous = useRef<{
    slot: number;
    messageId: string;
    time: number;
    found?: TranscriptLookupResult;
  }>(undefined);
  const search = useRef<{ slot?: number; time: number; focus: Element | null; jump: boolean }>(
    undefined,
  );
  const pendingRef = useRef<PendingJump>(undefined);
  const [pending, setPending] = useState<PendingJump>();

  useEffect(() => {
    let active = true;
    function cancel() {
      search.current = undefined;
      pendingRef.current = undefined;
      setPending(undefined);
    }
    function focusChanged(event: FocusEvent) {
      if (search.current && event.target !== search.current.focus) search.current = undefined;
      if (pendingRef.current && event.target !== pendingRef.current.focus) cancel();
    }
    async function jumpFound(
      found: TranscriptLookupResult,
      reasoningId?: string,
      segmentId?: string,
    ) {
      const next = {
        messageId: found.message.id,
        reasoningId,
        segmentId,
        focus: document.activeElement,
        loading: true,
      };
      pendingRef.current = next;
      announceForeground("Loading older messages.");
      const isCurrent = () =>
        active && pendingRef.current === next && focusUnchanged(next.focus) && !modalOpen();
      if ((await found.reveal(isCurrent)) && isCurrent()) setPending(next);
      else if (pendingRef.current === next) pendingRef.current = undefined;
    }
    function searchHistory(request: TranscriptLookupRequest, reason = false) {
      const lookup = latest.current.lookup;
      if (!lookup) {
        announceForeground(
          request.kind === "slot"
            ? "No message in that slot."
            : `No ${request.role} message available.`,
        );
        return;
      }
      const job = {
        slot: request.kind === "slot" ? request.slot : undefined,
        time: performance.now(),
        focus: document.activeElement,
        jump: false,
      };
      search.current = job;
      announceForeground("Searching older messages.");
      void lookup(request).then(
        (found) => {
          if (!active || search.current !== job) return;
          if (document.activeElement !== job.focus || modalOpen()) {
            search.current = undefined;
            return;
          }
          search.current = undefined;
          if (!found) {
            announceForeground(
              request.kind === "slot"
                ? "No message in that slot."
                : `No ${request.role} message available.`,
            );
            return;
          }
          if (request.kind === "slot") {
            if (job.jump) void jumpFound(found);
            else {
              previous.current = {
                slot: request.slot,
                messageId: found.message.id,
                time: job.time,
                found,
              };
              announceForeground(descriptor(found.message, latest.current.reading));
            }
            return;
          }
          const reasoning = reason
            ? found.message.parts.findLast((part) => part.type === "thinking")
            : undefined;
          if (reason && !reasoning) {
            announceForeground("No reasoning available in the latest assistant message.");
            return;
          }
          const response =
            request.role === "assistant" && !reason ? found.message.segments?.at(-1) : undefined;
          void jumpFound(found, reasoning?.id, response?.id);
        },
        (error: unknown) => {
          if (!active || search.current !== job) return;
          search.current = undefined;
          announceForeground(
            `Cannot search transcript: ${error instanceof Error ? error.message : String(error)}`,
          );
        },
      );
    }
    function jump(
      message: TranscriptMessage,
      reasoningId?: string,
      segmentId?: string,
      goLatest = true,
    ) {
      const next = {
        messageId: message.id,
        reasoningId,
        segmentId,
        focus: document.activeElement,
        loading: false,
      };
      pendingRef.current = next;
      setPending(next);
      if (goLatest) latest.current.onLatest?.();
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
        inTextField(target)
      )
        return;
      if (event.shiftKey) {
        if (event.key.toLowerCase() !== "c") return;
        event.preventDefault();
        previous.current = undefined;
        cancel();
        const message = latest.current.shortcutMessages.at(-1);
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
      const direction =
        event.code === "BracketLeft" || event.key === "["
          ? "older"
          : event.code === "BracketRight" || event.key === "]"
            ? "newer"
            : undefined;
      if (direction) {
        event.preventDefault();
        previous.current = undefined;
        cancel();
        const responses = latest.current.messages.flatMap((message) =>
          (message.segments ?? []).map((segment) => ({ message, segment })),
        );
        const activeElement = document.activeElement;
        const focused = activeElement?.closest<HTMLElement>("[data-transcript-segment]")?.dataset
          .transcriptSegment;
        const current = focused ? responses.findIndex(({ segment }) => segment.id === focused) : -1;
        const headings = [
          ...(root.current?.querySelectorAll<HTMLElement>("[data-segment-heading]") ?? []),
        ];
        const withinTranscript =
          activeElement &&
          root.current?.contains(activeElement) &&
          !headings.some((heading) => activeElement.contains(heading));
        const ordered = direction === "older" ? headings.toReversed() : headings;
        const nearest = withinTranscript
          ? ordered.find(
              (heading) =>
                activeElement.compareDocumentPosition(heading) &
                (direction === "older"
                  ? Node.DOCUMENT_POSITION_PRECEDING
                  : Node.DOCUMENT_POSITION_FOLLOWING),
            )
          : undefined;
        const target =
          current >= 0
            ? responses[current + (direction === "newer" ? 1 : -1)]
            : withinTranscript
              ? responses.find(({ segment }) => segment.id === nearest?.dataset.segmentHeading)
              : responses.at(direction === "newer" ? -1 : -2);
        if (target) jump(target.message, undefined, target.segment.id, false);
        else if (latest.current.onResponseBoundary) latest.current.onResponseBoundary(direction);
        else announceForeground(`No ${direction === "older" ? "previous" : "next"} response.`);
        return;
      }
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
        const message = latest.current.shortcutMessages.findLast((item) => item.role === role);
        if (!message) {
          searchHistory({ kind: "role", role }, key === "r");
          return;
        }
        if (key === "r") {
          const reasoning = message.parts.findLast((part) => part.type === "thinking");
          if (!reasoning) {
            announceForeground("No reasoning available in the latest assistant message.");
            return;
          }
          jump(message, reasoning.id);
        } else jump(message, undefined, key === "a" ? message.segments?.at(-1)?.id : undefined);
        return;
      }
      const slot = digit === "0" ? 9 : Number(digit) - 1;
      const now = performance.now();
      if (
        search.current?.slot === slot &&
        now - search.current.time <=
          resolveReadingSettings(latest.current.reading).doublePressIntervalMs
      ) {
        search.current.jump = true;
        return;
      }
      const last = previous.current;
      if (
        last?.slot === slot &&
        now - last.time <= resolveReadingSettings(latest.current.reading).doublePressIntervalMs
      ) {
        previous.current = undefined;
        if (last.found) {
          void jumpFound(last.found);
          return;
        }
        const message = latest.current.shortcutMessages.find((item) => item.id === last.messageId);
        if (!message) {
          cancel();
          announceForeground("The selected message is no longer available.");
          return;
        }
        jump(message);
        return;
      }
      cancel();
      const message = latest.current.shortcutMessages.at(-1 - slot);
      if (!message) {
        previous.current = undefined;
        searchHistory({ kind: "slot", slot });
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
  }, [onCopyError, root]);

  useEffect(() => {
    if (!pending) return;
    const jump = pending;
    let refocusTimer: ReturnType<typeof setTimeout> | undefined;
    let revealFrame: number | undefined;
    const frame = window.requestAnimationFrame(() => {
      if (pendingRef.current !== pending) return;
      if (!focusUnchanged(pending.focus) || modalOpen()) {
        pendingRef.current = undefined;
        setPending(undefined);
        return;
      }
      const { messages: current } = latest.current;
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
      if (
        pending.segmentId &&
        !current[target]?.segments?.some((segment) => segment.id === pending.segmentId)
      ) {
        pendingRef.current = undefined;
        setPending(undefined);
        announceForeground("The selected response is no longer available.");
        return;
      }
      const item = [
        ...(root.current?.querySelectorAll<HTMLElement>("[data-message-id]") ?? []),
      ].find((element) => element.dataset.messageId === pending.messageId);
      const destination = pending.reasoningId
        ? [...(item?.querySelectorAll<HTMLButtonElement>("[data-reasoning-trigger]") ?? [])].find(
            (element) => element.dataset.reasoningTrigger === pending.reasoningId,
          )
        : pending.segmentId
          ? [...(item?.querySelectorAll<HTMLElement>("[data-segment-heading]") ?? [])].find(
              (element) => element.dataset.segmentHeading === pending.segmentId,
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
        if (!focusUnchanged(jump.focus) || modalOpen() || !targetElement.isConnected) {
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
  }, [pending, root]);
}
