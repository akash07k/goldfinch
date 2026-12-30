import { memo, useCallback, useLayoutEffect, useRef, useState, type Ref } from "react";
import type { ReadingSettings } from "contracts";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import { Button } from "@/components/ui/button";
import { CopyableCodeBlock } from "@/components/ui/code-block";
import { Message, MessageContent, MessageHeader } from "@/components/ui/message";
import { toastFrontend } from "@/feedback/frontend-toast";
import { toastForeground } from "@/feedback/foreground-toast";
import { recordFrontendNotification } from "@/notifications/notification-client";
import { announceForeground } from "@/feedback/foreground-announcement";
import { writeClipboardText } from "@/platform/clipboard";
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "@/components/ui/message-scroller";
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceLine,
  TraceTitle,
} from "@/components/ui/trace";
import { TranscriptMarkdown } from "./render/transcript-markdown";
import { SegmentedContent } from "./render/segmented-content";
import { TranscriptUsage } from "./render/transcript-usage";
import { closeDisclosureOnEscape } from "../disclosure-escape";
import { messageTime } from "../message-time";
import { useTranscriptShortcuts } from "./use-transcript-shortcuts";
import type { TranscriptLookupRequest, TranscriptLookupResult } from "./use-transcript-shortcuts";
import type { TranscriptMessage } from "./data/transcript-messages";
import { QuestionHistory } from "../questions/question-history";
import { readQuestionHistory } from "../questions/question-history-data";

type Part = TranscriptMessage["parts"][number];
type ThinkingPart = Extract<Part, { type: "thinking" | "text" }>;
type ToolPart = Extract<Part, { type: "tool" }>;
type ShellPart = Extract<Part, { type: "shell" }>;
type HeadingLevels = "nested" | "authored";

function shellTruncationNotice(part: ShellPart) {
  if (!part.truncated) return "";
  return [
    "Output truncated.",
    part.fullOutputPath ? `Full output: ${part.fullOutputPath}` : "",
    part.fullOutputError ? `Cannot save full output: ${part.fullOutputError}` : "",
  ]
    .filter(Boolean)
    .join(" ");
}

function Shell({ part, context }: { part: ShellPart; context: string }) {
  const status = part.cancelled
    ? "Canceled"
    : part.exitCode === undefined
      ? "Exit status unavailable"
      : part.exitCode === 0
        ? "Completed"
        : `Failed with exit code ${part.exitCode}`;
  return (
    <>
      <p>
        {status}
        {part.excludeFromContext ? " (excluded from model context)" : ""}.
      </p>
      <CopyableCodeBlock
        size="sm"
        wrap
        value={part.command}
        label={`Shell command in ${context}`}
      />
      {part.output && (
        <SegmentedContent
          value={part.output}
          copyValue={[part.output, shellTruncationNotice(part)].filter(Boolean).join("\n")}
          label={`${part.truncated ? "Truncated shell" : "Shell"} output in ${context}`}
        />
      )}
      {part.truncated && <p>{shellTruncationNotice(part)}</p>}
    </>
  );
}

function Reasoning({
  part,
  headingLevels,
  label,
  hideThinkingBlock,
  initialChoice,
  onOpenChange,
  underGeneratedHeading,
}: {
  part: ThinkingPart;
  headingLevels: HeadingLevels;
  label: string;
  hideThinkingBlock?: boolean;
  initialChoice?: boolean;
  onOpenChange?: (open: boolean) => void;
  underGeneratedHeading?: boolean;
}) {
  const [manualOpen, setManualOpen] = useState(initialChoice);
  const open = manualOpen ?? hideThinkingBlock === false;
  const trigger = useRef<HTMLButtonElement>(null);
  function changeOpen(value: boolean) {
    setManualOpen(value);
    onOpenChange?.(value);
  }
  return (
    <Trace data-activity-entry={part.id}>
      <TraceCollapsible
        open={open}
        onOpenChange={changeOpen}
        onKeyDown={(event) =>
          closeDisclosureOnEscape(event, open, trigger.current, () => changeOpen(false))
        }
      >
        <TraceCollapsibleTrigger
          ref={trigger}
          data-reasoning-trigger={part.id}
          aria-label={`${part.streaming ? "Thinking" : "Reasoning"} in ${label}`}
        >
          <TraceLine status={part.streaming ? "running" : undefined}>
            <TraceTitle>{part.streaming ? "Thinking" : "Reasoning"}</TraceTitle>
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent role="region" aria-label={`Reasoning in ${label}`}>
          <TranscriptMarkdown
            text={part.text}
            streaming={part.streaming}
            headingLevels={headingLevels}
            messageLabel={`reasoning in ${label}`}
            underGeneratedHeading={underGeneratedHeading}
          />
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  );
}

function Tool({
  part,
  context,
  initialChoice,
  onOpenChange,
}: {
  part: ToolPart;
  context: string;
  initialChoice?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const [open, setOpen] = useState(initialChoice ?? false);
  const trigger = useRef<HTMLButtonElement>(null);
  function changeOpen(value: boolean) {
    setOpen(value);
    onOpenChange?.(value);
  }
  const question = readQuestionHistory(
    part.name,
    part.arguments,
    part.result,
    part.outcome,
    part.callId,
  );
  if (question) return <QuestionHistory {...question} />;
  const label =
    part.outcome === "running"
      ? "Running"
      : part.outcome === "success"
        ? "Completed"
        : part.outcome === "error"
          ? "Failed"
          : "Outcome unknown";
  const args = part.arguments === undefined ? undefined : JSON.stringify(part.arguments, null, 2);
  return (
    <Trace data-activity-entry={part.id}>
      <TraceCollapsible
        open={open}
        onOpenChange={changeOpen}
        onKeyDown={(event) =>
          closeDisclosureOnEscape(event, open, trigger.current, () => changeOpen(false))
        }
      >
        <TraceCollapsibleTrigger ref={trigger} aria-label={`${label}: ${part.name} in ${context}`}>
          <TraceLine
            status={
              part.outcome === "error"
                ? "error"
                : part.outcome === "running"
                  ? "running"
                  : undefined
            }
          >
            <TraceTitle>
              {label}: {part.name}
            </TraceTitle>
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent role="region" aria-label={`${part.name} tool call in ${context}`}>
          {args === undefined && part.result === undefined && (
            <p>No tool input or output available.</p>
          )}
          {args !== undefined && (
            <SegmentedContent
              value={args}
              title="Input"
              label={`Tool input in ${context}`}
              landmark={false}
            />
          )}
          {part.result !== undefined && (
            <SegmentedContent
              value={part.result}
              title="Output"
              label={`Tool output in ${context}`}
              landmark={false}
            />
          )}
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  );
}

type IndexedPart = { part: Part; index: number };
type ActivityMemory = { choices: Map<string, boolean>; groups: Map<string, boolean> };

function isActivity(part: Part) {
  return (
    part.type === "thinking" ||
    (part.type === "tool" &&
      !readQuestionHistory(part.name, part.arguments, part.result, part.outcome, part.callId))
  );
}

function ActivityRun({
  entries,
  headingLevels,
  position,
  hideThinkingBlock,
  memory,
  underGeneratedHeading,
}: {
  entries: IndexedPart[];
  headingLevels: HeadingLevels;
  position: number;
  hideThinkingBlock?: boolean;
  memory: ActivityMemory;
  underGeneratedHeading?: boolean;
}) {
  const grouped = entries.length > 1;
  const [wasGrouped, setWasGrouped] = useState(grouped);
  const [open, setOpen] = useState(() => memory.groups.get(entries[0]!.part.id) ?? false);
  const [firstChoice, setFirstChoice] = useState(() => memory.choices.get(entries[0]!.part.id));
  const [focused, setFocused] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const first = entries[0]!;
  if (grouped !== wasGrouped) {
    setWasGrouped(grouped);
    if (grouped)
      setOpen(
        focused || (firstChoice ?? (first.part.type === "thinking" && hideThinkingBlock === false)),
      );
  }
  useLayoutEffect(() => {
    if (grouped) entries.forEach(({ part }) => memory.groups.set(part.id, open));
  }, [entries, grouped, memory, open]);
  const running = entries.some(({ part }) => part.type === "tool" && part.outcome === "running");
  const failed = entries.some(({ part }) => part.type === "tool" && part.outcome === "error");
  const title = `Activity (${entries.length} entries${running ? ", Running" : ""}${failed ? ", Failed" : ""})`;
  return (
    <Trace>
      <TraceCollapsible
        data-activity-group
        open={!grouped || open}
        onOpenChange={setOpen}
        onFocusCapture={() => setFocused(true)}
        onBlurCapture={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
        }}
        onKeyDown={(event) =>
          closeDisclosureOnEscape(event, grouped && open, trigger.current, () => setOpen(false))
        }
      >
        {grouped && (
          <TraceCollapsibleTrigger
            ref={trigger}
            data-activity-trigger
            aria-label={`${title} in assistant message ${position}, parts ${first.index + 1} to ${entries.at(-1)!.index + 1}`}
          >
            <TraceLine status={failed ? "error" : running ? "running" : undefined}>
              <TraceTitle>{title}</TraceTitle>
            </TraceLine>
          </TraceCollapsibleTrigger>
        )}
        <TraceCollapsibleContent
          keepMounted
          className={grouped ? undefined : "mt-0 mb-0 ml-0 border-0 p-0 text-inherit"}
        >
          {entries.map(({ part, index }, entryIndex) => {
            const label = `assistant message ${position}, part ${index + 1}`;
            function onOpenChange(value: boolean) {
              memory.choices.set(part.id, value);
              if (entryIndex === 0) setFirstChoice(value);
            }
            return part.type === "thinking" ? (
              <Reasoning
                key={part.id}
                part={part}
                headingLevels={headingLevels}
                label={label}
                hideThinkingBlock={hideThinkingBlock}
                initialChoice={memory.choices.get(part.id)}
                onOpenChange={onOpenChange}
                underGeneratedHeading={underGeneratedHeading}
              />
            ) : part.type === "tool" ? (
              <Tool
                key={part.id}
                part={part}
                context={label}
                initialChoice={memory.choices.get(part.id)}
                onOpenChange={onOpenChange}
              />
            ) : null;
          })}
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  );
}

function copyText(message: TranscriptMessage) {
  return message.parts
    .map((part) => {
      if (part.type === "shell")
        return [part.command, part.output, shellTruncationNotice(part)].filter(Boolean).join("\n");
      if (part.type !== "tool") return part.text;
      return [
        part.name,
        part.arguments === undefined ? "" : JSON.stringify(part.arguments, null, 2),
        part.result ?? "",
      ]
        .filter(Boolean)
        .join("\n");
    })
    .join("\n\n");
}

const TranscriptRow = memo(function TranscriptRow({
  message,
  headingLevels,
  position,
  hideThinkingBlock,
  onCopyError,
}: {
  message: TranscriptMessage;
  headingLevels: HeadingLevels;
  position: number;
  hideThinkingBlock?: boolean;
  onCopyError?: (message: string) => void;
}) {
  const [copyError, setCopyError] = useState("");
  const [memory] = useState<ActivityMemory>(() => ({ choices: new Map(), groups: new Map() }));
  const content = useRef<HTMLDivElement>(null);
  const focused = useRef<{ id: string; element: HTMLElement; index: number } | undefined>(
    undefined,
  );
  useLayoutEffect(() => {
    const saved = focused.current;
    if (!saved || saved.element.isConnected || document.activeElement !== document.body) return;
    const entry = [
      ...(content.current?.querySelectorAll<HTMLElement>("[data-activity-entry]") ?? []),
    ].find((element) => element.dataset.activityEntry === saved.id);
    entry?.querySelectorAll<HTMLElement>("button, a[href], [tabindex]")[saved.index]?.focus();
  });
  let offset = 0;
  const groups = message.segments
    ? message.segments.map((segment) => {
        const indexed = segment.parts.map((part) => ({ part, index: offset++ }));
        return { segment, indexed };
      })
    : [{ segment: undefined, indexed: message.parts.map((part, index) => ({ part, index })) }];
  function renderParts(indexed: IndexedPart[], underGeneratedHeading: boolean) {
    const runs: IndexedPart[][] = [];
    for (const entry of indexed) {
      const previous = runs.at(-1);
      if (isActivity(entry.part) && previous && isActivity(previous[0]!.part)) previous.push(entry);
      else runs.push([entry]);
    }
    return runs.map((entries) => {
      const { part, index } = entries[0]!;
      const label = `${message.role} message ${position}, part ${index + 1}`;
      if (isActivity(part))
        return (
          <ActivityRun
            key={part.id}
            entries={entries}
            headingLevels={headingLevels}
            position={position}
            hideThinkingBlock={hideThinkingBlock}
            memory={memory}
            underGeneratedHeading={underGeneratedHeading}
          />
        );
      if (part.type === "tool") return <Tool key={part.id} part={part} context={label} />;
      if (part.type === "shell") return <Shell key={part.id} part={part} context={label} />;
      return (
        <Bubble key={part.id} variant={message.role === "user" ? "secondary" : "ghost"}>
          <BubbleContent>
            {part.extension && <p>Extension message</p>}
            <TranscriptMarkdown
              text={part.text}
              streaming={part.streaming}
              headingLevels={headingLevels}
              messageLabel={label}
              underGeneratedHeading={underGeneratedHeading}
            />
          </BubbleContent>
        </Bubble>
      );
    });
  }
  async function copy(value: string, label: string) {
    setCopyError("");
    try {
      if (!(await writeClipboardText(value))) return;
    } catch (error) {
      const detail = error instanceof Error ? error.message : "Cannot copy this message.";
      setCopyError(detail);
      const message = `Cannot copy message: ${detail}`;
      if (onCopyError) {
        recordFrontendNotification("error", message);
        onCopyError(message);
      } else toastFrontend(message, "error");
      return;
    }
    toastForeground(`${label} copied.`, "success");
  }
  return (
    <Message align={message.role === "user" ? "end" : "start"}>
      <MessageContent
        ref={content}
        onFocusCapture={(event) => {
          const element = event.target as HTMLElement;
          const entry = element.closest<HTMLElement>("[data-activity-entry]");
          if (!entry?.dataset.activityEntry) return;
          const index = [
            ...entry.querySelectorAll<HTMLElement>("button, a[href], [tabindex]"),
          ].indexOf(element);
          if (index >= 0) focused.current = { id: entry.dataset.activityEntry, element, index };
        }}
      >
        <MessageHeader>
          <h2 tabIndex={-1} data-message-heading={message.id}>
            {message.role === "user" ? "You" : message.role === "shell" ? "Shell" : "Assistant"}
            {message.timestamp !== undefined && (
              <>
                {" "}
                <time dateTime={new Date(message.timestamp).toISOString()}>
                  {messageTime(message.timestamp)}
                </time>
              </>
            )}
          </h2>
        </MessageHeader>
        {groups.map(({ segment, indexed }, index) => {
          if (!segment) return renderParts(indexed, false);
          const responseText = segment.parts
            .flatMap((part) => (part.type === "text" ? [part.text] : []))
            .filter(Boolean)
            .join("\n\n");
          const hasOmissions = segment.parts.some((part) => part.type !== "text");
          return (
            <section key={segment.id} data-transcript-segment={segment.id}>
              <h3 tabIndex={-1} data-segment-heading={segment.id}>
                {segment.extension ? "Extension" : "Assistant"} response {index + 1}
              </h3>
              {renderParts(indexed, true)}
              {hasOmissions && (
                <p>Reasoning and tool activity, including recorded questions, are not copied.</p>
              )}
              {!responseText.trim() && <p>No response text to copy.</p>}
              <Button
                type="button"
                variant="ghost"
                aria-label={`Copy ${segment.extension ? "extension " : ""}response text ${index + 1}, assistant message ${position}${hasOmissions ? ", excludes reasoning and tool activity" : ""}`}
                disabled={!responseText.trim()}
                onClick={() => void copy(responseText, "Response text")}
              >
                Copy response text
              </Button>
            </section>
          );
        })}
        {message.role === "assistant" && (
          <TranscriptUsage requests={message.requests ?? []} position={position} />
        )}
        <Button
          type="button"
          variant="ghost"
          aria-label={`Copy ${message.role} message ${position}`}
          onClick={() => void copy(copyText(message), "Message")}
        >
          Copy {message.role} message
        </Button>
        {copyError && <p>Cannot copy message: {copyError}</p>}
      </MessageContent>
    </Message>
  );
});

export function Transcript({
  messages,
  hideThinkingBlock,
  headingLevels = "nested",
  reading,
  inlineQuestionsRef,
  hasInlineQuestions = false,
  onCopyError,
  history,
  shortcutMessages,
  onShortcutLatest,
  lookupShortcut,
}: {
  messages: TranscriptMessage[];
  hideThinkingBlock?: boolean;
  headingLevels?: HeadingLevels;
  reading?: ReadingSettings;
  inlineQuestionsRef?: Ref<HTMLDivElement>;
  hasInlineQuestions?: boolean;
  onCopyError?: (message: string) => void;
  shortcutMessages?: TranscriptMessage[];
  onShortcutLatest?: () => void;
  lookupShortcut?: (
    request: TranscriptLookupRequest,
  ) => Promise<TranscriptLookupResult | undefined>;
  history?: {
    older: boolean;
    newer: boolean;
    latest: boolean;
    loading: boolean;
    pageKey?: string;
    onOlder: () => void;
    onNewer: () => void;
    onLatest: () => void;
  };
}) {
  const root = useRef<HTMLDivElement>(null);
  const pageFocus = useRef<{
    source: Element | null;
    previous?: string;
    direction: "older" | "newer";
    response?: boolean;
  }>(undefined);

  // The caller recreates this on every render, which would redraw every row.
  const latestCopyError = useRef(onCopyError);
  useLayoutEffect(() => {
    latestCopyError.current = onCopyError;
  });
  const stableCopyError = useCallback((message: string) => latestCopyError.current?.(message), []);
  const reportCopyError = onCopyError ? stableCopyError : undefined;

  useTranscriptShortcuts({
    messages,
    reading,
    root,
    onCopyError: reportCopyError,
    shortcutMessages,
    onLatest: onShortcutLatest,
    lookup: lookupShortcut,
    onResponseBoundary(direction) {
      if (!history || history.loading || !(direction === "older" ? history.older : history.newer)) {
        announceForeground(`No ${direction === "older" ? "previous" : "next"} response.`);
        return;
      }
      pageFocus.current = {
        source: document.activeElement,
        previous: history.pageKey,
        direction,
        response: true,
      };
      (direction === "older" ? history.onOlder : history.onNewer)();
    },
  });
  useLayoutEffect(() => {
    const pending = pageFocus.current;
    if (!pending || history?.loading) return;
    pageFocus.current = undefined;
    if (pending.previous === history?.pageKey) return;
    const sourceRemoved =
      pending.source instanceof HTMLElement &&
      !pending.source.isConnected &&
      document.activeElement === document.body &&
      document.hasFocus();
    if (document.activeElement !== pending.source && !sourceRemoved) return;
    let headings = root.current?.querySelectorAll<HTMLElement>(
      pending.response ? "[data-segment-heading]" : "[data-message-heading]",
    );
    if (pending.response && !headings?.length) {
      announceForeground("No responses on this page.");
      headings = root.current?.querySelectorAll<HTMLElement>("[data-message-heading]");
    }
    const heading =
      pending.direction === "older"
        ? headings?.item((headings?.length ?? 0) - 1)
        : headings?.item(0);
    const viewport = root.current?.querySelector<HTMLElement>(
      '[aria-label="Conversation transcript"]',
    );
    (heading ?? viewport)?.focus();
  }, [history?.loading, history?.pageKey, messages]);

  if (messages.length === 0 && !hasInlineQuestions && !history?.older && !history?.latest)
    return null;
  return (
    <MessageScrollerProvider autoScroll>
      <MessageScroller className="h-96" ref={root}>
        <MessageScrollerViewport
          aria-label="Conversation transcript"
          tabIndex={-1}
          onKeyDown={(event) => {
            if (
              !history ||
              history.loading ||
              !event.altKey ||
              event.ctrlKey ||
              event.metaKey ||
              event.shiftKey ||
              event.nativeEvent.isComposing ||
              (event.key !== "PageUp" && event.key !== "PageDown")
            )
              return;
            const older = event.key === "PageUp";
            event.preventDefault();
            if (!(older ? history.older : history.newer)) {
              announceForeground(`No ${older ? "older" : "newer"} page available.`);
              return;
            }
            pageFocus.current = {
              source: document.activeElement,
              previous: history.pageKey,
              direction: older ? "older" : "newer",
            };
            (older ? history.onOlder : history.onNewer)();
          }}
        >
          {history && (
            <div>
              <p>Find and heading navigation cover the current page only.</p>
              <Button
                type="button"
                aria-disabled={!history.older || history.loading}
                aria-keyshortcuts="Alt+PageUp"
                onClick={() => {
                  if (history.older && !history.loading) history.onOlder();
                }}
              >
                Older messages
              </Button>
              <Button
                type="button"
                aria-disabled={!history.newer || history.loading}
                aria-keyshortcuts="Alt+PageDown"
                onClick={() => {
                  if (history.newer && !history.loading) history.onNewer();
                }}
              >
                Newer messages
              </Button>
              <Button
                type="button"
                aria-disabled={!history.latest}
                onClick={() => {
                  if (history.latest) history.onLatest();
                }}
              >
                Latest messages
              </Button>
            </div>
          )}
          <MessageScrollerContent role="none" aria-live="off">
            {messages.map((message, index) => (
              <MessageScrollerItem key={message.id} messageId={message.id}>
                <TranscriptRow
                  message={message}
                  headingLevels={headingLevels}
                  position={index + 1}
                  hideThinkingBlock={hideThinkingBlock}
                  onCopyError={reportCopyError}
                />
              </MessageScrollerItem>
            ))}
            <div ref={inlineQuestionsRef} />
          </MessageScrollerContent>
        </MessageScrollerViewport>
        <MessageScrollerButton
          onClick={(event) => {
            if (document.activeElement !== event.currentTarget) return;
            const headings = root.current?.querySelectorAll<HTMLElement>("[data-message-heading]");
            const target =
              headings?.item(headings.length - 1) ??
              root.current?.querySelector<HTMLElement>('[aria-label="Conversation transcript"]');
            target?.focus({ preventScroll: true });
          }}
        />
      </MessageScroller>
    </MessageScrollerProvider>
  );
}
