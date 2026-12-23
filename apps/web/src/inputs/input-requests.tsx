import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  resolveFeedbackSettings,
  type ConversationState,
  type FeedbackSettings,
  type InputRequest,
  type QuestionFormRequest,
  type QuestionPresentation,
} from "contracts";
import { Button } from "@/components/ui/button";
import { announceForeground } from "../feedback/foreground-announcement";
import { toastForeground } from "../feedback/foreground-toast";
import { useDeferredErrorToast } from "../feedback/use-deferred-error-toast";
import { InputDialog, type InputDraft } from "./input-dialog";
import { InputCountdown } from "./input-countdown";
import { useDeferredInput } from "./deferred-input-context";
import { isUnhandledEscape } from "../escape-key";
import { QuestionFormRequestView } from "../questions/question-form-request";
import { modalOpen } from "../sessions/session-shortcuts";
import { useRetryFocus } from "../settings/use-retry-focus";
import { focusMessageBoxWhenRemoved } from "../composer/focus-when-removed";

function PendingRequest({
  request,
  current,
  foreground,
  connected,
  blockedByQuestion,
  feedback,
  onAnswerStart,
  onAnswerSuccess,
  onAnswerFailure,
}: {
  request: InputRequest;
  current: boolean;
  foreground: boolean;
  connected: boolean;
  blockedByQuestion: boolean;
  feedback?: FeedbackSettings;
  onAnswerStart: (noticeReported?: boolean) => void;
  onAnswerSuccess: () => void;
  onAnswerFailure: (message: string) => void;
}) {
  const [draft, setDraft] = useState<InputDraft>();
  const [warned] = useState(() => new Set<number>());
  const [deferred, setDeferred] = useState(false);
  const defer = useCallback(() => setDeferred(true), []);
  const resume = useCallback(() => setDeferred(false), []);
  if (blockedByQuestion && !deferred) setDeferred(true);
  return (
    <>
      {foreground && (
        <ForegroundRequest
          request={request}
          connected={connected}
          feedback={feedback}
          warned={warned}
          deferred={deferred}
          onDefer={defer}
          onResume={resume}
          draft={draft}
          onDraftChange={setDraft}
          onAnswerStart={onAnswerStart}
          onAnswerSuccess={onAnswerSuccess}
          onAnswerFailure={onAnswerFailure}
        />
      )}
      {/* The dialog is closed while deferred, so warn from here. */}
      {current && deferred && "expiresAt" in request && request.expiresAt !== undefined && (
        <InputCountdown
          expiresAt={request.expiresAt}
          visible={false}
          warningSeconds={resolveFeedbackSettings(feedback).inputWarningSeconds}
          warned={warned}
        />
      )}
    </>
  );
}

/** Focuses the target once a closing dialog is done; unforced, only when focus was lost. */
function focusAfterDialog(target: () => HTMLElement | null, force: boolean) {
  queueMicrotask(() => {
    const focused = document.activeElement;
    if (!modalOpen() && (force || !focused?.isConnected || focused === document.body))
      target()?.focus();
  });
}

function ForegroundRequest({
  request,
  connected,
  feedback,
  warned,
  deferred,
  onDefer,
  onResume,
  draft,
  onDraftChange,
  onAnswerStart,
  onAnswerSuccess,
  onAnswerFailure,
}: {
  request: InputRequest;
  connected: boolean;
  feedback?: FeedbackSettings;
  warned: Set<number>;
  deferred: boolean;
  onDefer: () => void;
  onResume: () => void;
  draft?: InputDraft;
  onDraftChange: (draft: InputDraft) => void;
  onAnswerStart: (noticeReported?: boolean) => void;
  onAnswerSuccess: () => void;
  onAnswerFailure: (message: string) => void;
}) {
  const laterButton = useRef<HTMLButtonElement>(null);
  const openedFromButton = useRef(false);
  const handledLater = useRef(false);
  const answered = useRef(false);
  const register = useDeferredInput()?.register;
  const mcpAuthorizationUrl = request.method === "input" ? request.mcpAuthorizationUrl : undefined;
  useLayoutEffect(() => {
    if (!deferred || !register) return;
    return register({
      sessionId: request.sessionId,
      id: request.id,
      resume: onResume,
      ...(mcpAuthorizationUrl && { mcpAuthorizationUrl }),
    });
  }, [deferred, register, request.sessionId, request.id, mcpAuthorizationUrl, onResume]);
  useLayoutEffect(() => {
    if (!deferred || !handledLater.current) return;
    handledLater.current = false;
    focusAfterDialog(() => laterButton.current, openedFromButton.current);
    openedFromButton.current = false;
  }, [deferred]);
  useLayoutEffect(
    () => () => {
      // An input that expires takes a focused "Answer pending input" button with it.
      focusMessageBoxWhenRemoved(laterButton.current)();
      if (!answered.current) return;
      const fromButton = openedFromButton.current;
      // This cleanup runs before the dialog's own, so queue behind its focus restore.
      queueMicrotask(() =>
        focusAfterDialog(() => document.getElementById("conversation-draft"), fromButton),
      );
    },
    [],
  );
  if (deferred) {
    return (
      <Button
        ref={laterButton}
        type="button"
        onClick={() => {
          openedFromButton.current = true;
          onResume();
        }}
      >
        Answer pending input
      </Button>
    );
  }
  const { inputCountdown, inputWarningSeconds } = resolveFeedbackSettings(feedback);
  return (
    <InputDialog
      request={request}
      connected={connected}
      countdown={inputCountdown}
      warningSeconds={inputWarningSeconds}
      warned={warned}
      draft={draft}
      onDraftChange={onDraftChange}
      onHandleLater={() => {
        handledLater.current = true;
        onDefer();
      }}
      onAnswerStart={(noticeReported) => {
        answered.current = true;
        onAnswerStart(noticeReported);
      }}
      onAnswerSuccess={onAnswerSuccess}
      onAnswerFailure={(message) => {
        answered.current = false;
        onAnswerFailure(message);
      }}
    />
  );
}

export function InputRequests({
  session,
  background,
  connected,
  feedback,
  questionPresentation = "modal",
  inlineQuestionsTarget = null,
  onQuestionDialogChange,
}: {
  session: ConversationState["session"];
  background?: ConversationState["background"];
  connected: boolean;
  feedback?: FeedbackSettings;
  questionPresentation?: QuestionPresentation;
  inlineQuestionsTarget?: HTMLElement | null;
  onQuestionDialogChange?: (question: { sessionId: string; id: string } | null) => void;
}) {
  const tracked = useRef(new Set<string>());
  const handled = useRef(new Set<string>());
  const answering = useRef(new Set<string>());
  const removedWhileAnswering = useRef(new Set<string>());
  const deferredNotices = useRef(new Set<string>());
  const deferredFormNotices = useRef(new Map<string, string>());
  const formTracked = useRef(new Set<string>());
  const formHandled = useRef(new Set<string>());
  const [submittedForms, setSubmittedForms] = useState<Map<string, QuestionFormRequest>>(
    () => new Map(),
  );
  // An unknown outcome can leave a form that only the user can remove.
  const [dismissedForms, setDismissedForms] = useState<ReadonlySet<string>>(() => new Set());
  const keepFocus = useRetryFocus(() => document.getElementById("conversation-draft"));
  const { report: reportAnswerFailure } = useDeferredErrorToast();
  const activeSession = useRef(session?.sessionId);
  const [openQuestion, setOpenQuestion] = useState<string>();
  const [showList, setShowList] = useState(false);
  const [returnToList, setReturnToList] = useState(false);
  const [questionSession, setQuestionSession] = useState(session?.sessionId);
  const headings = useRef(new Map<string, HTMLHeadingElement>());
  const listHeading = useRef<HTMLHeadingElement>(null);
  const answerButton = useRef<HTMLElement>(null);
  const setAnswerButton = useCallback((button: HTMLElement | null) => {
    answerButton.current = button;
    const release = focusMessageBoxWhenRemoved(button);
    return () => {
      release();
      answerButton.current = null;
    };
  }, []);
  const returnFocus = useRef<HTMLElement>(null);
  const listOpener = useRef<HTMLElement>(null);
  const listHadFocus = useRef(false);
  const requests = [
    ...(session?.inputs ?? []),
    ...(background?.flatMap((item) => item.inputs) ?? []),
  ];
  const liveForms = [
    ...(session?.questions ?? []),
    ...(background?.flatMap((item) => item.questions ?? []) ?? []),
  ];
  const liveFormIds = new Set(liveForms.map((request) => request.id));
  const forms = [
    ...liveForms,
    ...[...submittedForms.values()].filter((item) => !liveFormIds.has(item.id)),
  ].filter((item) => !dismissedForms.has(item.id));
  const questions = forms.filter((request) => request.sessionId === session?.sessionId);
  const questionOpen =
    questionPresentation === "modal" && questions.some((request) => request.id === openQuestion);
  const extension = session?.inputs[0];

  useLayoutEffect(() => {
    if (!questionOpen || !session?.sessionId || !openQuestion || !onQuestionDialogChange) return;
    onQuestionDialogChange({ sessionId: session.sessionId, id: openQuestion });
    return () => onQuestionDialogChange(null);
  }, [questionOpen, session?.sessionId, openQuestion, onQuestionDialogChange]);

  if (questionSession !== session?.sessionId) {
    setQuestionSession(session?.sessionId);
    setOpenQuestion(undefined);
    setShowList(false);
  } else if (showList && questions.length < 2) {
    setShowList(false);
  }

  const restoreListOpener = useCallback(() => {
    const opener = listOpener.current;
    const target =
      opener?.isConnected &&
      opener !== document.body &&
      !opener.closest("[hidden]") &&
      !opener.matches(':disabled, [aria-disabled="true"]')
        ? opener
        : (answerButton.current ?? document.getElementById("conversation-draft"));
    target?.focus();
  }, []);

  useLayoutEffect(() => {
    if (questions.length < 2 && listHadFocus.current) restoreListOpener();
    if (!showList || questions.length < 2) listHadFocus.current = false;
  }, [showList, questions.length, restoreListOpener]);

  useLayoutEffect(() => {
    if (!showList) return;
    const target = returnToList ? returnFocus.current : listHeading.current;
    (target?.isConnected ? target : listHeading.current)?.focus();
  }, [showList, returnToList]);

  function forgetSubmitted(id: string) {
    setSubmittedForms((current) => {
      const next = new Map(current);
      next.delete(id);
      return next;
    });
  }

  function chooseQuestion(request: Pick<InputRequest, "id">, opener?: HTMLElement) {
    if (modalOpen()) {
      announceForeground("Handle the open dialog before opening another request.");
      return;
    }
    setShowList(false);
    if (questionPresentation === "inline") {
      setReturnToList(false);
      const heading = headings.current.get(request.id);
      if (heading) heading.focus();
      else announceForeground("The question is unavailable.");
      return;
    }
    if (showList) {
      setReturnToList(true);
      returnFocus.current = opener ?? listHeading.current;
    } else {
      setReturnToList(false);
      returnFocus.current =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : answerButton.current;
    }
    setOpenQuestion(request.id);
  }

  function answerQuestions() {
    if (!questions.length) {
      announceForeground("No questions are pending in this session.");
      return;
    }
    if (modalOpen()) {
      announceForeground("Handle the open dialog before opening another request.");
      return;
    }
    if (questions.length === 1) chooseQuestion(questions[0]!);
    else {
      setReturnToList(false);
      returnFocus.current =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : answerButton.current;
      listOpener.current = returnFocus.current;
      setShowList(true);
    }
  }

  useEffect(() => {
    const message = "An input request is no longer pending; it was answered, expired, or canceled.";
    function flush() {
      for (const id of deferredNotices.current) {
        if (!toastForeground(message, "info")) return;
        deferredNotices.current.delete(id);
      }
      for (const [id, notice] of deferredFormNotices.current) {
        if (!toastForeground(notice, "info")) return;
        deferredFormNotices.current.delete(id);
      }
    }
    window.addEventListener("focus", flush);
    document.addEventListener("visibilitychange", flush);
    return () => {
      window.removeEventListener("focus", flush);
      document.removeEventListener("visibilitychange", flush);
    };
  }, []);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        event.repeat ||
        event.isComposing ||
        event.keyCode === 229 ||
        !event.altKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.metaKey ||
        (event.key !== "/" && event.code !== "Slash")
      )
        return;
      event.preventDefault();
      answerQuestions();
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  });

  const reportRemoval = useCallback((id: string) => {
    if (
      !toastForeground(
        "An input request is no longer pending; it was answered, expired, or canceled.",
        "info",
      )
    )
      deferredNotices.current.add(id);
  }, []);
  const reportFormNotice = useCallback((id: string, message: string) => {
    if (!toastForeground(message, "info")) deferredFormNotices.current.set(id, message);
  }, []);

  useEffect(() => {
    activeSession.current = session?.sessionId;
    const pending = new Set([
      ...(session?.inputs.map((input) => input.id) ?? []),
      ...(background?.flatMap((item) => item.inputs.map((input) => input.id)) ?? []),
    ]);
    for (const id of tracked.current) {
      if (pending.has(id)) continue;
      tracked.current.delete(id);
      if (!handled.current.delete(id)) {
        if (answering.current.has(id)) removedWhileAnswering.current.add(id);
        else reportRemoval(id);
      }
    }
    for (const id of pending) tracked.current.add(id);
  }, [session, background, reportRemoval]);

  useEffect(() => {
    const pending = new Set([
      ...(session?.questions?.map((request) => request.id) ?? []),
      ...(background?.flatMap((item) => item.questions?.map((request) => request.id) ?? []) ?? []),
    ]);
    for (const id of formTracked.current) {
      if (pending.has(id) || submittedForms.has(id)) continue;
      formTracked.current.delete(id);
      if (!formHandled.current.delete(id))
        reportFormNotice(id, "A question is no longer pending; its outcome is unknown.");
    }
    for (const id of pending) formTracked.current.add(id);
  }, [session, background, submittedForms, reportFormNotice]);

  return (
    <>
      {questions.length > 0 && (
        <Button
          ref={setAnswerButton}
          type="button"
          aria-keyshortcuts="Alt+/"
          onClick={answerQuestions}
        >
          Answer {questions.length === 1 ? "question" : "questions"}
        </Button>
      )}
      {(showList || (questionOpen && returnToList)) && questions.length > 1 && (
        <section
          aria-labelledby="pending-questions-heading"
          hidden={!showList}
          onFocusCapture={() => {
            listHadFocus.current = true;
          }}
          onBlurCapture={(event) => {
            if (
              !(event.relatedTarget instanceof Node) ||
              !event.currentTarget.contains(event.relatedTarget)
            )
              listHadFocus.current = false;
          }}
          onKeyDown={(event) => {
            if (!isUnhandledEscape(event.nativeEvent)) return;
            event.preventDefault();
            event.stopPropagation();
            setShowList(false);
            setReturnToList(false);
            restoreListOpener();
          }}
        >
          <h2 id="pending-questions-heading" ref={listHeading} tabIndex={-1}>
            Pending questions
          </h2>
          <ul>
            {questions.map((request) => (
              <li key={request.id}>
                <Button
                  type="button"
                  variant="outline"
                  onClick={(event) => chooseQuestion(request, event.currentTarget)}
                >
                  {request.form.message}
                </Button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {requests.map((request) => {
        const onAnswerStart = (noticeReported = false) => {
          if (!returnFocus.current?.isConnected) returnFocus.current = answerButton.current;
          if (noticeReported) handled.current.add(request.id);
          else answering.current.add(request.id);
        };
        const onAnswerSuccess = () => {
          answering.current.delete(request.id);
          removedWhileAnswering.current.delete(request.id);
          deferredNotices.current.delete(request.id);
          if (tracked.current.has(request.id)) handled.current.add(request.id);
        };
        const onAnswerFailure = (message: string) => {
          answering.current.delete(request.id);
          handled.current.delete(request.id);
          if (removedWhileAnswering.current.delete(request.id)) reportRemoval(request.id);
          reportAnswerFailure(message, message, request.id);
        };
        return (
          <PendingRequest
            key={request.id}
            request={request}
            current={session?.sessionId === request.sessionId}
            foreground={!questionOpen && extension?.id === request.id}
            connected={connected}
            blockedByQuestion={questionOpen && session?.sessionId === request.sessionId}
            feedback={feedback}
            onAnswerStart={onAnswerStart}
            onAnswerSuccess={onAnswerSuccess}
            onAnswerFailure={onAnswerFailure}
          />
        );
      })}
      {forms.map((request) => (
        <QuestionFormRequestView
          key={request.id}
          request={request}
          foreground={session?.sessionId === request.sessionId}
          connected={connected}
          presentation={questionPresentation}
          inlineTarget={inlineQuestionsTarget}
          open={questionOpen && openQuestion === request.id}
          returnFocus={returnFocus}
          onHeading={(heading) => {
            if (heading) headings.current.set(request.id, heading);
            else headings.current.delete(request.id);
          }}
          onClose={() => {
            if (returnToList && questions.length > 1) setShowList(true);
            else if (!returnFocus.current?.isConnected) returnFocus.current = answerButton.current;
            setOpenQuestion(undefined);
          }}
          onAnswerStart={() => {
            if (!returnFocus.current?.isConnected) returnFocus.current = answerButton.current;
            setSubmittedForms((current) => new Map(current).set(request.id, request));
          }}
          onAnswerOutcome={(status) => {
            if (status === "unknown") {
              reportFormNotice(request.id, "The question outcome is unknown.");
              return;
            }
            formHandled.current.add(request.id);
            forgetSubmitted(request.id);
            if (status === "settled")
              reportFormNotice(
                request.id,
                "This question was already resolved by another submission.",
              );
            else if (status === "interrupted")
              reportFormNotice(
                request.id,
                "This question was interrupted before the answer was accepted.",
              );
            else deferredFormNotices.current.delete(request.id);
          }}
          onAnswerFailure={(message) => {
            // Once the form is off screen, its own alert cannot report the failure.
            if (activeSession.current !== request.sessionId)
              reportAnswerFailure(message, message, request.id);
          }}
          keepFocus={keepFocus}
          onDismiss={() => {
            returnFocus.current = null;
            formHandled.current.add(request.id);
            setDismissedForms((current) => new Set(current).add(request.id));
            forgetSubmitted(request.id);
            setOpenQuestion(undefined);
            reportFormNotice(request.id, "Question dismissed.");
          }}
        />
      ))}
    </>
  );
}
