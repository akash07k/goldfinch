import {
  Component,
  createRef,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import type {
  ConversationState,
  QuestionPresentation,
  ReadingSettings,
  TranscriptPageResult,
} from "contracts";
import { Transcript } from "./transcript";
import { transcriptMessages, type TranscriptMessage } from "./data/transcript-messages";
import { useDeferredErrorToast } from "../feedback/use-deferred-error-toast";
import { useSessionReferences } from "../sessions/session-references";
import { loadTranscriptPage } from "../conversation/conversation";
import { announceForeground } from "../feedback/foreground-announcement";
import type { TranscriptLookupRequest, TranscriptLookupResult } from "./use-transcript-shortcuts";

export function SessionTranscript({
  session,
  messages,
  reading,
  questionPresentation,
  inlineQuestionsRef,
}: {
  session: ConversationState["session"];
  messages: TranscriptMessage[];
  reading?: ReadingSettings;
  questionPresentation: QuestionPresentation;
  inlineQuestionsRef: Ref<HTMLDivElement>;
}) {
  const { report } = useDeferredErrorToast();
  const references = useSessionReferences();
  const sessionId = session?.sessionId;
  const revision = session?.transcriptWindow?.revision;
  const current = useRef(sessionId);
  const label = references.capture(sessionId ?? "");
  useLayoutEffect(() => {
    current.current = sessionId;
  }, [sessionId]);
  function reportCopyError(message: string) {
    const contextual = () => `${message} Session: ${label()}`;
    report(
      current.current === sessionId ? message : contextual(),
      contextual,
      `${sessionId}\0${message}`,
    );
  }
  if (!session) return null;
  return (
    <TranscriptFocus sessionId={session.sessionId} revision={revision}>
      <PagedTranscript
        key={`transcript:${session.sessionId}:${revision ?? ""}`}
        session={session}
        messages={messages}
        reading={reading}
        questionPresentation={questionPresentation}
        inlineQuestionsRef={inlineQuestionsRef}
        onCopyError={reportCopyError}
      />
    </TranscriptFocus>
  );
}

class TranscriptFocus extends Component<{
  sessionId: string;
  revision?: string;
  children: ReactNode;
}> {
  private root = createRef<HTMLDivElement>();

  getSnapshotBeforeUpdate(previous: Readonly<{ sessionId: string; revision?: string }>) {
    return (
      previous.sessionId === this.props.sessionId &&
      previous.revision !== this.props.revision &&
      Boolean(this.root.current?.contains(document.activeElement))
    );
  }

  componentDidUpdate(_previous: unknown, _state: unknown, restore: boolean) {
    if (!restore || document.activeElement !== document.body || !document.hasFocus()) return;
    const viewport = this.root.current?.querySelector<HTMLElement>(
      '[aria-label="Conversation transcript"]',
    );
    (viewport ?? this.root.current)?.focus();
  }

  render() {
    return (
      <div ref={this.root} role="region" aria-label="Conversation transcript" tabIndex={-1}>
        {this.props.children}
      </div>
    );
  }
}

type Page = Pick<TranscriptPageResult, "anchor" | "before"> & {
  limit: number;
  ends: string[];
  messages: TranscriptMessage[];
  forwardBoundary?: { firstEntryId: string; before?: string };
};

function PagedTranscript({
  session,
  messages,
  reading,
  questionPresentation,
  inlineQuestionsRef,
  onCopyError,
}: {
  session: NonNullable<ConversationState["session"]>;
  messages: TranscriptMessage[];
  reading?: ReadingSettings;
  questionPresentation: QuestionPresentation;
  inlineQuestionsRef: Ref<HTMLDivElement>;
  onCopyError: (message: string) => void;
}) {
  const [page, setPage] = useState<Page>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [latestChanged, setLatestChanged] = useState(false);
  const request = useRef(0);
  const [previous, setPrevious] = useState<{
    messages: TranscriptMessage[];
    window: NonNullable<ConversationState["session"]>["transcriptWindow"];
  }>(() => ({ messages, window: session.transcriptWindow }));
  useLayoutEffect(
    () => () => {
      request.current++;
    },
    [],
  );
  if (previous.messages !== messages || previous.window !== session.transcriptWindow) {
    const changed =
      previous.messages.length !== messages.length ||
      previous.messages.some((message, index) => message !== messages[index]);
    setPrevious({ messages, window: session.transcriptWindow });
    if (changed && (page || loading)) setLatestChanged(true);
    if (
      !page &&
      !loading &&
      previous.window?.anchor &&
      previous.messages.length > 0 &&
      !messages.some((message) => message.id === previous.messages[0]?.id)
    ) {
      setPage({
        anchor: previous.window.anchor,
        before: previous.window.before,
        limit: previous.window.limit,
        ends: [previous.window.anchor],
        messages: previous.messages,
      });
      if (changed) setLatestChanged(true);
    }
  }

  async function showPage(
    anchor: string,
    end: string,
    limit: number,
    ends: string[],
    forwardBoundary?: Page["forwardBoundary"],
    isCurrent: () => boolean = () => true,
  ) {
    const id = ++request.current;
    setLoading(true);
    setError("");
    try {
      const next = await loadTranscriptPage({ sessionId: session.sessionId, anchor, end, limit });
      if (request.current !== id || !isCurrent()) return false;
      const restore = ends.length === 1 ? forwardBoundary : undefined;
      const start = restore
        ? next.entries.findIndex((entry) => entry.id === restore.firstEntryId)
        : 0;
      if (start < 0) throw new Error("Transcript history changed. Return to the latest messages.");
      const rendered = transcriptMessages({
        sessionId: session.sessionId,
        entries: next.entries.slice(start),
      });
      setPage({
        anchor: next.anchor,
        before: restore ? restore.before : next.before,
        limit,
        ends,
        messages: rendered,
        forwardBoundary,
      });
      announceForeground("Transcript page loaded.");
      return true;
    } catch (reason) {
      if (request.current !== id || !isCurrent()) return false;
      if (!page) setLatestChanged(false);
      const message = reason instanceof Error ? reason.message : String(reason);
      setError(message);
      announceForeground(`Cannot load transcript page: ${message}`);
      return false;
    } finally {
      if (request.current === id) setLoading(false);
    }
  }
  function older() {
    if (loading) return;
    if (page?.before) {
      void showPage(
        page.anchor,
        page.before,
        page.limit,
        [...page.ends, page.before],
        page.forwardBoundary,
      );
    } else if (!page && session.transcriptWindow?.anchor && session.transcriptWindow.before) {
      const { anchor, before, limit } = session.transcriptWindow;
      void showPage(anchor, before, limit, [anchor, before]);
    }
  }
  function newer() {
    if (loading || !page) return;
    if (page.ends.length < 2) {
      void showNewer(page);
      return;
    }
    const ends = page.ends.slice(0, -1);
    void showPage(page.anchor, ends[ends.length - 1]!, page.limit, ends, page.forwardBoundary);
  }
  async function showNewer(current: Page) {
    const id = ++request.current;
    setLoading(true);
    setError("");
    try {
      const next = await loadTranscriptPage({
        sessionId: session.sessionId,
        anchor: current.anchor,
        end: current.ends[0]!,
        limit: current.limit,
        direction: "newer",
      });
      if (request.current !== id) return;
      if (!next.entries.length) {
        latest();
        return;
      }
      if (!next.end) throw new Error("The transcript page is missing its cursor.");
      const rendered = transcriptMessages({ sessionId: session.sessionId, entries: next.entries });
      setPage({
        anchor: next.anchor,
        before: next.before,
        limit: current.limit,
        ends: [next.end],
        messages: rendered,
        forwardBoundary: { firstEntryId: next.entries[0]!.id, before: next.before },
      });
      announceForeground("Transcript page loaded.");
    } catch (reason) {
      if (request.current !== id) return;
      const message = reason instanceof Error ? reason.message : String(reason);
      setError(message);
      announceForeground(`Cannot load transcript page: ${message}`);
    } finally {
      if (request.current === id) setLoading(false);
    }
  }
  function latest() {
    request.current++;
    setLoading(false);
    setError("");
    setLatestChanged(false);
    setPage(undefined);
    announceForeground("Showing latest messages.");
  }
  async function lookup(
    needle: TranscriptLookupRequest,
  ): Promise<TranscriptLookupResult | undefined> {
    const window = session.transcriptWindow;
    if (!window?.anchor || !window.before) return;
    const { anchor, limit } = window;
    const ends = [anchor];
    let end: string | undefined = window.before;
    let slot = needle.kind === "slot" ? needle.slot - messages.length : 0;
    while (end) {
      const currentEnd = end;
      ends.push(currentEnd);
      const next = await loadTranscriptPage({
        sessionId: session.sessionId,
        anchor,
        end: currentEnd,
        limit,
      });
      const candidates = transcriptMessages({
        sessionId: session.sessionId,
        entries: next.entries,
      });
      const message =
        needle.kind === "slot"
          ? candidates.at(-1 - slot)
          : candidates.findLast((item) => item.role === needle.role);
      if (message) {
        const path = [...ends];
        return {
          message,
          reveal: (isCurrent) => showPage(anchor, currentEnd, limit, path, undefined, isCurrent),
        };
      }
      if (needle.kind === "slot") slot -= candidates.length;
      end = next.before;
    }
  }
  return (
    <>
      {page && (
        <p>
          Viewing earlier history. Live output and later changes appear in the latest messages.
          {latestChanged && " Latest messages have changed."}
        </p>
      )}
      {error && <p role="alert">Cannot load transcript page: {error}</p>}
      <Transcript
        messages={page?.messages ?? messages}
        hideThinkingBlock={
          reading?.respectPiReasoningVisibility ? session.hideThinkingBlock : undefined
        }
        headingLevels={reading?.headingLevels}
        reading={reading}
        inlineQuestionsRef={inlineQuestionsRef}
        hasInlineQuestions={questionPresentation === "inline" && Boolean(session.questions?.length)}
        onCopyError={onCopyError}
        shortcutMessages={messages}
        onShortcutLatest={page ? latest : undefined}
        lookupShortcut={lookup}
        history={{
          older: Boolean(page ? page.before : session.transcriptWindow?.before),
          newer: Boolean(page),
          latest: Boolean(page),
          latestChanged,
          loading,
          pageKey: page?.ends[page.ends.length - 1],
          onOlder: older,
          onNewer: newer,
          onLatest: latest,
        }}
      />
    </>
  );
}
