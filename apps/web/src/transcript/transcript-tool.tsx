import { useRef, useState } from "react";
import { CopyableCodeBlock } from "@/components/ui/code-block";
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceLine,
  TraceTitle,
} from "@/components/ui/trace";
import { closeDisclosureOnEscape } from "../disclosure-escape";
import { QuestionHistory } from "../questions/question-history";
import { readQuestionHistory } from "../questions/question-history-data";
import type { TranscriptMessage } from "./data/transcript-messages";
import { SegmentedContent } from "./render/segmented-content";

type Part = TranscriptMessage["parts"][number];
type ToolPart = Extract<Part, { type: "tool" }>;
type ShellPart = Extract<Part, { type: "shell" }>;

export function shellTruncationNotice(part: ShellPart) {
  if (!part.truncated) return "";
  return [
    "Output truncated.",
    part.fullOutputPath ? `Full output: ${part.fullOutputPath}` : "",
    part.fullOutputError ? `Cannot save full output: ${part.fullOutputError}` : "",
  ]
    .filter(Boolean)
    .join(" ");
}

export function Shell({ part, context }: { part: ShellPart; context: string }) {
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

export function Tool({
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
