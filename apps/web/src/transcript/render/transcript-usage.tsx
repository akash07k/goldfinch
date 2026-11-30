import { useRef, useState } from "react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { ChevronDownIcon, ChevronUpIcon } from "lucide-react";
import { closeDisclosureOnEscape } from "../../disclosure-escape";
import {
  costValue,
  total,
  totalCostSource,
  usageValue,
  type AssistantRequest,
} from "../data/assistant-usage";

const tokens = [
  ["Input tokens (excluding cache)", "input"],
  ["Output tokens", "output"],
  ["Cache-read input tokens", "cacheRead"],
  ["Cache-write input tokens", "cacheWrite"],
  ["One-hour cache-write tokens (included in cache-write)", "cacheWrite1h"],
  ["Reasoning tokens (included in output)", "reasoning"],
  ["Total tokens", "totalTokens"],
] as const;
const costs = [
  ["Input cost", "input"],
  ["Output cost", "output"],
  ["Cache-read cost", "cacheRead"],
  ["Cache-write cost", "cacheWrite"],
  ["Total cost", "total"],
] as const;

function UsageList({ requests }: { requests: AssistantRequest[] }) {
  if (!requests.length)
    return (
      <ul>
        <li>Assistant request usage is unavailable.</li>
      </ul>
    );
  return (
    <>
      <p>
        These totals cover assistant messages only. Separately reported tool and compaction usage is
        not included. Grouped input can include repeated context and is not the current context
        window size.
      </p>
      <ul>
        <li>
          Grouped totals ({requests.length} {requests.length === 1 ? "request" : "requests"})
          <ul>
            {tokens.map(([label, field]) => (
              <li key={field}>
                {label}: {total(requests.map((request) => usageValue(request, field)))}
              </li>
            ))}
            {costs.map(([label, field]) => (
              <li key={field}>
                {label}: {total(requests.map((request) => costValue(request, field)))} USD (
                {field === "total" ? totalCostSource(requests) : "catalog estimates"})
              </li>
            ))}
          </ul>
        </li>
        {requests.map((request, index) => (
          <li key={index}>
            Assistant request {index + 1}
            <ul>
              <li>Provider: {request.provider ?? "unavailable"}</li>
              <li>Requested model: {request.model ?? "unavailable"}</li>
              <li>Reported model: {request.responseModel ?? "unavailable"}</li>
              <li>Pi thinking level: {request.thinkingLevel ?? "unavailable"}</li>
              <li>Provider thinking level: {request.providerThinkingLevel ?? "unavailable"}</li>
              <li>
                Request duration:{" "}
                {request.durationMs === undefined ? "unavailable" : `${request.durationMs} ms`}
              </li>
              <li>
                Outcome: {request.pending ? "in progress" : (request.stopReason ?? "unavailable")}
              </li>
              <li>Provider finish reason: {request.rawStopReason ?? "unavailable"}</li>
              {tokens.map(([label, field]) => (
                <li key={field}>
                  {label}: {usageValue(request, field) ?? "unavailable"}
                </li>
              ))}
              {costs.map(([label, field]) => (
                <li key={field}>
                  {label}: {costValue(request, field) ?? "unavailable"} USD (
                  {costValue(request, field) === undefined
                    ? "source unavailable"
                    : field === "total" && request.totalFromProvider
                      ? "provider-reported"
                      : "catalog estimate"}
                  )
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
      <p>
        Catalog estimates are not provider bills. Zero catalog prices are unavailable when their
        pricing is unknown.
      </p>
    </>
  );
}

export function TranscriptUsage({
  requests,
  position,
}: {
  requests: AssistantRequest[];
  position: number;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      className="flex w-full flex-col"
      onKeyDown={(event) =>
        closeDisclosureOnEscape(event, open, trigger.current, () => setOpen(false))
      }
    >
      <CollapsibleTrigger
        ref={trigger}
        aria-label={`Usage in assistant message ${position}`}
        className="group/usage relative flex flex-1 items-start justify-between rounded-lg border border-transparent py-2.5 text-left text-sm font-medium transition-all motion-reduce:transition-none outline-none hover:underline focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        Usage
        <ChevronDownIcon
          aria-hidden="true"
          className="ml-auto size-4 shrink-0 text-muted-foreground group-aria-expanded/usage:hidden"
        />
        <ChevronUpIcon
          aria-hidden="true"
          className="ml-auto hidden size-4 shrink-0 text-muted-foreground group-aria-expanded/usage:inline"
        />
      </CollapsibleTrigger>
      <CollapsibleContent
        role="region"
        aria-label={`Usage in assistant message ${position}`}
        className="h-(--collapsible-panel-height) overflow-hidden text-sm transition-[height] duration-200 motion-reduce:transition-none data-ending-style:h-0 data-starting-style:h-0"
      >
        <div className="pt-0 pb-2.5 [&_a]:underline [&_a]:underline-offset-3 [&_a]:hover:text-foreground [&_p:not(:last-child)]:mb-4">
          <UsageList requests={requests} />
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}
