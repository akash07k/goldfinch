import { useLayoutEffect, useRef, useState, type Ref } from "react";
import { defaultReadingSettings, type ReadingSettings } from "contracts";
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
import { TranscriptUsage } from "./render/transcript-usage";
import { closeDisclosureOnEscape } from "../disclosure-escape";
import { messageTime } from "../message-time";
import { useTranscriptShortcuts } from "./use-transcript-shortcuts";
import type { TranscriptMessage } from "./data/transcript-messages";
import { QuestionHistory } from "../questions/question-history";
import { readQuestionHistory } from "../questions/question-history-data";

type Part = TranscriptMessage["parts"][number];
type ThinkingPart = Extract<Part, { type: "thinking" | "text" }>;
type ToolPart = Extract<Part, { type: "tool" }>;
type ShellPart = Extract<Part, { type: "shell" }>;
type HeadingLevels = "nested" | "authored";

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
        <CopyableCodeBlock
          size="sm"
          wrap
          value={part.output}
          label={`Shell output in ${context}`}
        />
      )}
      {part.truncated && (
        <p>
          Output truncated.
          {part.fullOutputPath ? ` Full output: ${part.fullOutputPath}` : ""}
          {part.fullOutputError ? ` Cannot save full output: ${part.fullOutputError}` : ""}
        </p>
      )}
    </>
  );
}

function Reasoning({
  part,
  headingLevels,
  label,
  hideThinkingBlock,
}: {
  part: ThinkingPart;
  headingLevels: HeadingLevels;
  label: string;
  hideThinkingBlock?: boolean;
}) {
  const [manualOpen, setManualOpen] = useState<boolean>();
  const open = manualOpen ?? hideThinkingBlock === false;
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <Trace>
      <TraceCollapsible
        open={open}
        onOpenChange={setManualOpen}
        onKeyDown={(event) =>
          closeDisclosureOnEscape(event, open, trigger.current, () => setManualOpen(false))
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
          />
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  );
}

function Tool({ part, context }: { part: ToolPart; context: string }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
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
    <Trace>
      <TraceCollapsible
        open={open}
        onOpenChange={setOpen}
        onKeyDown={(event) =>
          closeDisclosureOnEscape(event, open, trigger.current, () => setOpen(false))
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
            <CopyableCodeBlock
              size="sm"
              wrap
              value={args}
              title="Input"
              label={`Tool input in ${context}`}
              landmark={false}
            />
          )}
          {part.result !== undefined && (
            <CopyableCodeBlock
              size="sm"
              wrap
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

function copyText(message: TranscriptMessage) {
  return message.parts
    .map((part) => {
      if (part.type === "shell") return [part.command, part.output].filter(Boolean).join("\n");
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

function TranscriptRow({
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
  async function copy() {
    setCopyError("");
    try {
      if (!(await writeClipboardText(copyText(message)))) return;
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
    toastForeground("Message copied.", "success");
  }
  return (
    <Message align={message.role === "user" ? "end" : "start"}>
      <MessageContent>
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
        {message.parts.map((part, index) => {
          const label = `${message.role} message ${position}, part ${index + 1}`;
          if (part.type === "thinking")
            return (
              <Reasoning
                key={part.id}
                part={part}
                headingLevels={headingLevels}
                label={label}
                hideThinkingBlock={hideThinkingBlock}
              />
            );
          if (part.type === "tool") return <Tool key={part.id} part={part} context={label} />;
          if (part.type === "shell") return <Shell key={part.id} part={part} context={label} />;
          return (
            <Bubble key={part.id} variant={message.role === "user" ? "secondary" : "ghost"}>
              <BubbleContent>
                <TranscriptMarkdown
                  text={part.text}
                  streaming={part.streaming}
                  headingLevels={headingLevels}
                  messageLabel={label}
                />
              </BubbleContent>
            </Bubble>
          );
        })}
        {message.role === "assistant" && (
          <TranscriptUsage requests={message.requests ?? []} position={position} />
        )}
        <Button
          type="button"
          variant="ghost"
          aria-label={`Copy ${message.role} message ${position}`}
          onClick={() => void copy()}
        >
          Copy {message.role} message
        </Button>
        {copyError && <p>Cannot copy message: {copyError}</p>}
      </MessageContent>
    </Message>
  );
}

export function Transcript({
  messages,
  hideThinkingBlock,
  headingLevels = "nested",
  loadSize = defaultReadingSettings.transcriptLoadSize,
  reading,
  inlineQuestionsRef,
  hasInlineQuestions = false,
  onCopyError,
}: {
  messages: TranscriptMessage[];
  hideThinkingBlock?: boolean;
  headingLevels?: HeadingLevels;
  loadSize?: number;
  reading?: ReadingSettings;
  inlineQuestionsRef?: Ref<HTMLDivElement>;
  hasInlineQuestions?: boolean;
  onCopyError?: (message: string) => void;
}) {
  const [firstId, setFirstId] = useState<string | undefined>(
    () => messages[Math.max(0, messages.length - loadSize)]?.id,
  );
  const pending = useRef(false);
  const root = useRef<HTMLDivElement>(null);
  const lastScrollTop = useRef(0);
  const index = messages.findIndex((message) => message.id === firstId);
  const start = index < 0 ? Math.max(0, messages.length - loadSize) : index;
  if (index < 0 && messages.length > 0) setFirstId(messages[start]?.id);

  useTranscriptShortcuts({
    messages,
    start,
    firstId,
    loadSize,
    reading,
    root,
    setFirstId,
    onCopyError,
  });
  useLayoutEffect(() => {
    if (pending.current) {
      pending.current = false;
      announceForeground("Older messages loaded.");
    }
  }, [firstId]);

  function loadOlder() {
    if (pending.current) return;
    if (start === 0) {
      announceForeground("No older messages available.");
      return;
    }
    pending.current = true;
    announceForeground("Loading older messages.");
    setFirstId(messages[Math.max(0, start - loadSize)]?.id);
  }

  if (messages.length === 0 && !hasInlineQuestions) return null;
  return (
    <MessageScrollerProvider autoScroll>
      <MessageScroller className="h-96" ref={root}>
        <MessageScrollerViewport
          aria-label="Conversation transcript"
          tabIndex={-1}
          onScroll={(event) => {
            const top = event.currentTarget.scrollTop;
            if (top < lastScrollTop.current && top <= 128 && start > 0) loadOlder();
            lastScrollTop.current = top;
          }}
          onWheel={(event) => {
            if (event.deltaY < 0 && event.currentTarget.scrollTop === 0 && start > 0) loadOlder();
          }}
        >
          <div>
            <p>
              {start > 0
                ? "Older messages are available. Find and heading navigation cover loaded messages only."
                : "All older messages are loaded."}
            </p>
            <Button type="button" aria-disabled={start === 0} onClick={loadOlder}>
              Load older messages
            </Button>
          </div>
          <MessageScrollerContent role="none" aria-live="off">
            {messages.slice(start).map((message, index) => (
              <MessageScrollerItem key={message.id} messageId={message.id}>
                <TranscriptRow
                  message={message}
                  headingLevels={headingLevels}
                  position={start + index + 1}
                  hideThinkingBlock={hideThinkingBlock}
                  onCopyError={onCopyError}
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
