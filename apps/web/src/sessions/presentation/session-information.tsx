import { useImperativeHandle, useRef, useState, type Ref } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { AnnouncementDetails } from "../../feedback/announcement-details";
import { announceForeground } from "../../feedback/foreground-announcement";
import { loadPiChangelog, loadSessionStats } from "../../conversation/conversation";
import type { ForegroundDetails } from "../../feedback/foreground-history";
import { modalOpen } from "../session-shortcuts";
import { TranscriptMarkdown } from "../../transcript/render/transcript-markdown";

type InformationControl = "session" | "changelog";
export type SessionInformationControl = {
  show: (
    sessionId: string,
    control: InformationControl,
    argument: string | undefined,
    canPresent: () => boolean,
  ) => boolean | Promise<void>;
};

function releases(text: string) {
  const headings = [...text.matchAll(/^##\s+\[?(\d+\.\d+\.\d+)\]?[^\r\n]*/gm)];
  if (!headings.length) throw new Error("No Pi release notes found.");
  return headings.map((heading, index) => ({
    label: heading[0].replace(/^##\s+/, ""),
    text: text.slice(heading.index, headings[index + 1]?.index).trim(),
  }));
}

export function SessionInformation({
  sessionId,
  controlRef,
}: {
  sessionId: string | undefined;
  controlRef: Ref<SessionInformationControl>;
}) {
  const [stats, setStats] = useState<ForegroundDetails | null>(null);
  const [notes, setNotes] = useState<ReturnType<typeof releases> | null>(null);
  const [version, setVersion] = useState(0);
  const returnFocus = useRef<HTMLElement>(null);
  const title = useRef<HTMLHeadingElement>(null);

  useImperativeHandle(controlRef, () => ({
    show(id, control, argument, canPresent) {
      if (argument) return Promise.reject(new Error(`/${control} takes no arguments.`));
      if (id !== sessionId || !canPresent() || modalOpen()) return false;
      returnFocus.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      return (async () => {
        if (control === "changelog") {
          announceForeground("Loading release notes.");
          const entries = releases(await loadPiChangelog(id));
          if (!canPresent() || modalOpen()) throw new Error("The conversation or draft changed.");
          setVersion(0);
          setNotes(entries);
          return;
        }
        announceForeground("Loading session information.");
        const stats = await loadSessionStats(id);
        if (!canPresent() || modalOpen()) throw new Error("The conversation or draft changed.");
        const promptTokens = stats.tokens.input + stats.tokens.cacheRead + stats.tokens.cacheWrite;
        const warming = stats.cacheWarming;
        const price = (amount: number, known: boolean) =>
          known
            ? `$${amount} USD`
            : amount > 0
              ? `$${amount} USD (partial; some pricing unavailable)`
              : "Unavailable (pricing not confirmed)";
        const rebilling = stats.cacheRebilling;
        setStats({
          title: "Session statistics",
          fields: [
            { label: "Scope", value: "All entries in the session file, including branches" },
            { label: "Session ID", value: stats.sessionId },
            { label: "Session file", value: stats.sessionFile ?? "In memory" },
            { label: "Total messages", value: String(stats.totalMessages) },
            { label: "User messages", value: String(stats.userMessages) },
            { label: "Assistant messages", value: String(stats.assistantMessages) },
            { label: "Tool calls", value: String(stats.toolCalls) },
            { label: "Tool results", value: String(stats.toolResults) },
            { label: "Input tokens (excluding cache)", value: String(stats.tokens.input) },
            { label: "Output tokens", value: String(stats.tokens.output) },
            { label: "Cache-read input tokens", value: String(stats.tokens.cacheRead) },
            { label: "Cache-write input tokens", value: String(stats.tokens.cacheWrite) },
            { label: "Prompt input tokens", value: String(promptTokens) },
            {
              label: "Cache hit rate",
              value: promptTokens
                ? `${((stats.tokens.cacheRead / promptTokens) * 100).toFixed(1)}%`
                : "Unavailable",
            },
            { label: "Total tokens", value: String(stats.tokens.total) },
            { label: "Cache warming mode", value: warming.mode },
            {
              label: "Cache warming status",
              value: [
                warming.state,
                warming.reason,
                warming.nextWarmAt === undefined
                  ? undefined
                  : `next: ${new Date(warming.nextWarmAt).toLocaleString()}`,
                warming.action === undefined ? undefined : `decision: ${warming.action}`,
                warming.extensionOverride ? "extension override" : undefined,
              ]
                .filter(Boolean)
                .join("; "),
            },
            ...(warming.missCost === undefined
              ? []
              : [{ label: "Cache miss penalty estimate", value: `$${warming.missCost} USD` }]),
            ...(warming.warmCost === undefined
              ? []
              : [{ label: "Cache refresh cost estimate", value: `$${warming.warmCost} USD` }]),
            {
              label: "Pi cost estimate",
              value: `${price(
                stats.cost,
                stats.usageBreakdown.every((item) => item.costKnown),
              )}; not a provider bill`,
            },
            ...stats.usageBreakdown.map((item) => ({
              label: `Usage: ${item.key}`,
              value: `${item.tokens} tokens; ${price(item.cost, item.costKnown)}`,
            })),
            ...(rebilling.missCount === 0
              ? []
              : [
                  {
                    label: "Estimated cache re-billing",
                    value: `${rebilling.missedTokens} tokens, ${rebilling.missCount} misses; ${price(rebilling.missedCost, rebilling.costKnown)}`,
                  },
                ]),
          ],
        });
      })();
    },
  }));

  return (
    <>
      <AnnouncementDetails
        details={stats}
        onClose={() => setStats(null)}
        returnFocus={returnFocus}
      />
      <Dialog open={notes !== null} onOpenChange={(open) => !open && setNotes(null)}>
        <DialogContent
          initialFocus={title}
          finalFocus={returnFocus}
          showCloseButton={false}
          className="max-h-[calc(100vh-2rem)] overflow-y-auto"
        >
          <DialogHeader>
            <DialogTitle ref={title} tabIndex={-1}>
              Pi release notes
            </DialogTitle>
          </DialogHeader>
          {notes && (
            <>
              <label htmlFor="pi-release-version">Release</label>
              <select
                id="pi-release-version"
                value={version}
                onChange={(event) => setVersion(Number(event.target.value))}
              >
                {notes.map((entry, index) => (
                  <option key={index} value={index}>
                    {entry.label}
                  </option>
                ))}
              </select>
              <TranscriptMarkdown
                text={notes[version].text}
                streaming={false}
                messageLabel="Pi release notes"
              />
            </>
          )}
          <DialogFooter>
            <Button type="button" onClick={() => setNotes(null)}>
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
