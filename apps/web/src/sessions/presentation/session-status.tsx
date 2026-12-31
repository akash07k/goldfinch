import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { resolveFeedbackSettings, type ConversationState, type FeedbackSettings } from "contracts";
import { AnnouncementDetails } from "../../feedback/announcement-details";
import {
  announceForeground,
  isForeground,
  repeatForeground,
} from "../../feedback/foreground-announcement";
import {
  latestForeground,
  reportHistoryError,
  type ForegroundDetails,
} from "../../feedback/foreground-history";
import { modalOpen } from "../session-shortcuts";
import { elapsedMessage, nextProgressMessage, type ProgressBags } from "./progress-messages";
import { useTypingSound } from "../../feedback/use-typing-sound";
import { useRemoteGenerationSound } from "../../feedback/use-remote-sounds";
import type { RemoteSoundPlayer } from "../../feedback/remote-sounds";

type Session = ConversationState["session"];

function contextDetails(session: NonNullable<Session>) {
  const usage = session.contextUsage;
  const percent =
    usage?.percent == null ? "Unavailable" : `${Number(usage.percent.toFixed(1))} percent`;
  const tokens = usage?.tokens == null ? "Unavailable" : String(usage.tokens);
  const fields = [
    { label: "Context usage", value: percent },
    { label: "Estimated tokens used", value: tokens },
  ];
  if (!usage) return { message: "Context usage and estimated tokens unavailable.", fields };
  fields.push({ label: "Maximum tokens", value: String(usage.contextWindow) });
  const spokenPercent =
    usage.percent === null ? "Context usage unavailable." : `Context usage ${percent}.`;
  const spokenTokens =
    usage.tokens === null ? "Estimated tokens unavailable" : `${tokens} estimated tokens used`;
  return {
    message: `${spokenPercent} ${spokenTokens}; maximum ${usage.contextWindow} tokens.`,
    fields,
  };
}

function statusAnnouncement(session: Session, connected: boolean) {
  const title = "Session status";
  if (!connected || !session) {
    const message = !connected
      ? "Session status unavailable while disconnected."
      : "No session selected.";
    return { message, details: { title, text: message } satisfies ForegroundDetails };
  }
  const activity = session.activity ?? (session.idle ? "idle" : "working");
  const steering = session.queues?.steering.length;
  const followUp = session.queues?.followUp.length;
  const queues =
    steering === undefined || followUp === undefined
      ? "Queue counts unavailable."
      : `${steering} steering and ${followUp} follow-up messages queued.`;
  const fields: { label: string; value: string }[] = [{ label: "Activity", value: activity }];
  const workingMessage =
    session.status === "ready" &&
    !session.idle &&
    (activity === "streaming" || activity === "working")
      ? session.extensionUI?.workingMessage
      : undefined;
  if (workingMessage) fields.push({ label: "Working message", value: workingMessage });
  for (const { text } of session.extensionUI?.statuses ?? []) {
    if (text) fields.push({ label: "Extension status", value: text });
  }
  if (steering === undefined || followUp === undefined) {
    fields.push({ label: "Queues", value: "Unavailable" });
  } else {
    fields.push(
      { label: "Steering messages queued", value: String(steering) },
      { label: "Follow-up messages queued", value: String(followUp) },
    );
  }
  return {
    message: `Session ${activity}. ${queues}${workingMessage ? ` ${workingMessage}` : ""}`,
    details: { title, fields } satisfies ForegroundDetails,
  };
}

function modelAnnouncement(session: Session, connected: boolean) {
  const title = "Model and context";
  if (!connected || !session) {
    const message = !connected
      ? "Session model and context unavailable while disconnected."
      : "No session selected.";
    return { message, details: { title, text: message } satisfies ForegroundDetails };
  }
  const modelName = session.model && (session.model.name || session.model.id);
  const model = session.model
    ? `Model ${modelName}, ${session.model.provider}.`
    : "Model unavailable.";
  const thinking = session.thinkingLevel
    ? `Thinking level ${session.thinkingLevel}.`
    : "Thinking level unavailable.";
  const fields = [
    {
      label: "Model",
      value: modelName || "Unavailable",
    },
  ];
  if (session.model) fields.push({ label: "Provider", value: session.model.provider });
  fields.push({ label: "Thinking level", value: session.thinkingLevel ?? "Unavailable" });
  const context = contextDetails(session);
  fields.push(...context.fields);
  return {
    message: `${model} ${thinking} ${context.message}`,
    details: { title, fields } satisfies ForegroundDetails,
  };
}

export function SessionStatus({
  session,
  connected,
  feedback,
  typingConnection,
  reportTyping,
  remoteSoundPlayer,
  remoteSoundRevision = 0,
  openQuestion,
  soundMuted = false,
  progressSpeechMuted = false,
}: {
  session: Session;
  connected: boolean;
  feedback?: FeedbackSettings;
  typingConnection?: string | null;
  reportTyping?: (message: string) => void;
  remoteSoundPlayer?: RemoteSoundPlayer;
  remoteSoundRevision?: number;
  openQuestion?: { sessionId: string; id: string } | null;
  soundMuted?: boolean;
  progressSpeechMuted?: boolean;
}) {
  const [details, setDetails] = useState<ForegroundDetails | null>(null);
  const returnFocus = useRef<HTMLElement>(null);
  const focusVersion = useRef(0);
  const previous = useRef<{
    key: string;
    time: number;
    details: Promise<ForegroundDetails | null>;
  } | null>(null);
  const currentSession = useRef(session);
  const currentQuestion = useRef(openQuestion);
  const {
    periodicStatus,
    periodicIntervalSeconds,
    workingMessageStyle,
    typingSound,
    soundTheme,
    generationSoundPauseMs,
  } = resolveFeedbackSettings(feedback);
  const sessionId = session?.sessionId;
  const working = session?.status === "ready" && !session.idle;
  const generating =
    working && (session?.activity === undefined || session.activity === "streaming");
  const workingMessage =
    working &&
    (session?.activity === undefined ||
      session.activity === "streaming" ||
      session.activity === "working")
      ? session?.extensionUI?.workingMessage
      : undefined;
  useTypingSound(
    typingConnection,
    sessionId,
    connected && !!sessionId && generating && typingSound && !soundMuted,
    soundTheme,
    generationSoundPauseMs,
    reportTyping ?? console.error,
  );
  useRemoteGenerationSound(
    remoteSoundPlayer,
    connected && !!sessionId && generating && typingSound && !soundMuted,
    soundTheme,
    generationSoundPauseMs,
    remoteSoundRevision,
    reportTyping ?? console.error,
  );
  useLayoutEffect(() => {
    currentSession.current = session;
    currentQuestion.current = openQuestion;
  }, [session, openQuestion]);
  useEffect(() => {
    function invalidateFocus() {
      focusVersion.current += 1;
    }
    document.addEventListener("focusin", invalidateFocus);
    window.addEventListener("blur", invalidateFocus);
    return () => {
      document.removeEventListener("focusin", invalidateFocus);
      window.removeEventListener("blur", invalidateFocus);
      invalidateFocus();
    };
  }, []);
  const progressBags = useRef<ProgressBags>({});
  const run = useRef<{
    sessionId?: string;
    working: boolean;
    startedAt?: number;
    minutes: number;
  }>({ working: false, minutes: 0 });
  // Elapsed time is reported only for work seen starting; other start times are unknown.
  useEffect(() => {
    const last = run.current;
    const watched = connected ? sessionId : undefined;
    if (last.sessionId === watched && last.working === working) return;
    const started = watched !== undefined && last.sessionId === watched && working;
    run.current = {
      sessionId: watched,
      working,
      startedAt: started ? Date.now() : undefined,
      minutes: 0,
    };
  }, [connected, sessionId, working]);
  useEffect(() => {
    if (!connected || !sessionId || !working || !periodicStatus || progressSpeechMuted) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const interval = periodicIntervalSeconds * 1000;
    function schedule(remaining: number) {
      const delay = Math.min(remaining, 2_147_483_647);
      timer = setTimeout(() => {
        if (!isForeground()) {
          timer = undefined;
          return;
        }
        if (remaining > delay) {
          schedule(remaining - delay);
          return;
        }
        const current = currentSession.current;
        if (
          current &&
          current.sessionId === sessionId &&
          current.status === "ready" &&
          !current.idle
        ) {
          const activity = current.activity ?? "working";
          const question = currentQuestion.current;
          const inline =
            document.activeElement instanceof Element
              ? document.activeElement.closest<HTMLElement>(
                  "[data-inline-question-session][data-inline-question-id]",
                )
              : null;
          const focusedQuestion =
            inline?.dataset.inlineQuestionSession && inline.dataset.inlineQuestionId
              ? {
                  sessionId: inline.dataset.inlineQuestionSession,
                  id: inline.dataset.inlineQuestionId,
                }
              : undefined;
          const activeQuestion = question ?? focusedQuestion;
          const inInputRequest = [
            ...document.querySelectorAll<HTMLElement>(
              "[data-input-request-session]:not([data-closed])",
            ),
          ].some((dialog) => dialog.dataset.inputRequestSession === current.sessionId);
          if (
            activity === "waiting" &&
            (inInputRequest ||
              (activeQuestion?.sessionId === current.sessionId &&
                current.inputs.length === 0 &&
                current.questions?.length === 1 &&
                current.questions[0]?.id === activeQuestion.id))
          ) {
            schedule(interval);
            return;
          }
          let message: string;
          if (activity === "streaming" || activity === "working") {
            const { startedAt } = run.current;
            const minutes =
              startedAt === undefined ? 0 : Math.floor((Date.now() - startedAt) / 60_000);
            if (current.extensionUI?.workingMessage) {
              message = current.extensionUI.workingMessage;
            } else if (minutes > run.current.minutes) {
              run.current.minutes = minutes;
              message = elapsedMessage(minutes, workingMessageStyle);
              // At long intervals every report is a time report, so add a message to it.
              if (periodicIntervalSeconds >= 60) {
                message += ` ${nextProgressMessage(progressBags.current, workingMessageStyle)}`;
              }
            } else message = nextProgressMessage(progressBags.current, workingMessageStyle);
          } else {
            message = activity === "waiting" ? "Waiting for input." : `Session ${activity}.`;
          }
          announceForeground(message, { title: "Session status", text: message });
        }
        schedule(interval);
      }, delay);
    }
    function syncTimer() {
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
      if (!isForeground()) return;
      schedule(interval);
    }
    syncTimer();
    window.addEventListener("focus", syncTimer);
    window.addEventListener("blur", syncTimer);
    document.addEventListener("visibilitychange", syncTimer);
    return () => {
      if (timer !== undefined) clearTimeout(timer);
      window.removeEventListener("focus", syncTimer);
      window.removeEventListener("blur", syncTimer);
      document.removeEventListener("visibilitychange", syncTimer);
    };
  }, [
    connected,
    sessionId,
    working,
    periodicStatus,
    periodicIntervalSeconds,
    workingMessageStyle,
    progressSpeechMuted,
  ]);
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        event.repeat ||
        event.isComposing ||
        event.keyCode === 229 ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        (event.key !== "F4" && (event.key !== "F9" || event.shiftKey))
      )
        return;
      const blocked = modalOpen();
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        target.id !== "conversation-draft" &&
        // F4 opens a native select, so leave it alone there even in a dialog.
        ((event.key === "F4" && target.matches("select")) ||
          (!blocked && (target.matches("input, textarea, select") || target.isContentEditable)))
      )
        return;
      event.preventDefault();
      if (blocked && event.key === "F4") {
        repeatForeground("Close the dialog or menu to use session status shortcuts.");
        return;
      }
      const key = event.key === "F4" && event.shiftKey ? "Shift+F4" : event.key;
      const now = performance.now();
      // Details would open a second dialog, so an open dialog or menu only repeats.
      if (!blocked && previous.current?.key === key && now - previous.current.time <= 1000) {
        const focus = document.activeElement;
        const version = focusVersion.current;
        void previous.current.details.then((snapshot) => {
          if (
            snapshot &&
            focusVersion.current === version &&
            document.activeElement === focus &&
            !modalOpen()
          ) {
            returnFocus.current = focus instanceof HTMLElement ? focus : null;
            setDetails(snapshot);
          }
        });
        previous.current = null;
        return;
      }
      if (key === "F9") {
        const snapshot = latestForeground()
          .then((latest) => {
            const message = latest?.message ?? "No foreground announcements yet.";
            repeatForeground(message);
            return latest?.details ?? { title: "Announcement", text: message };
          })
          .catch((error: unknown) => {
            reportHistoryError(error);
            return null;
          });
        previous.current = { key, time: now, details: snapshot };
      } else {
        const announcement = event.shiftKey
          ? modelAnnouncement(session, connected)
          : statusAnnouncement(session, connected);
        announceForeground(announcement.message, announcement.details);
        previous.current = { key, time: now, details: Promise.resolve(announcement.details) };
      }
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [session, connected]);

  return (
    <>
      {session && <p>{contextDetails(session).message}</p>}
      {session && Boolean(session.extensionUI?.statuses.length || workingMessage) && (
        <section aria-label="Extension status">
          {workingMessage && <p>{workingMessage}</p>}
          {session.extensionUI?.statuses.map(({ key, text }) => (
            <p key={key}>{text}</p>
          ))}
        </section>
      )}
      <AnnouncementDetails
        details={details}
        onClose={() => setDetails(null)}
        returnFocus={returnFocus}
      />
    </>
  );
}
