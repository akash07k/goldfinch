import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import type {
  QuestionFormRequest,
  QuestionFormResponse,
  QuestionFormSubmission,
  QuestionFormSubmissionResult,
  QuestionPresentation,
} from "contracts";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { submitQuestionForm } from "../conversation/question-form";
import { createQuestionFormDraft } from "./question-form-draft";
import { QuestionFormPanel } from "./question-form-panel";

export function QuestionFormRequestView({
  request,
  foreground,
  connected,
  presentation,
  contextExpanded = true,
  inlineTarget,
  open,
  returnFocus,
  onHeading,
  onClose,
  onAnswerStart,
  onAnswerOutcome,
  onAnswerFailure,
  onDismiss,
  keepFocus,
}: {
  request: QuestionFormRequest;
  foreground: boolean;
  connected: boolean;
  presentation: QuestionPresentation;
  contextExpanded?: boolean;
  inlineTarget: HTMLElement | null;
  open: boolean;
  returnFocus: RefObject<HTMLElement | null>;
  onHeading: (heading: HTMLHeadingElement | null) => void;
  onClose: () => void;
  onAnswerStart: (submission: QuestionFormSubmission) => void;
  onAnswerOutcome: (status: QuestionFormSubmissionResult["status"]) => void;
  onAnswerFailure: (message: string) => void;
  onDismiss: () => void;
  /** Takes a clicked button that may be removed, so that its focus can be restored. */
  keepFocus: (button: HTMLElement) => void;
}) {
  const [draft, setDraft] = useState(() => createQuestionFormDraft(request.form));
  const [attempt, setAttempt] = useState<QuestionFormSubmission>();
  const [answering, setAnswering] = useState(false);
  const [error, setError] = useState<{ message: string; toasted?: boolean }>();
  const [dismissible, setDismissible] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const inFlight = useRef(false);
  const onScreen = useRef(false);

  useLayoutEffect(() => {
    onScreen.current = foreground && (presentation === "inline" ? Boolean(inlineTarget) : open);
  });

  useLayoutEffect(() => {
    if (!foreground || presentation !== "inline" || !inlineTarget) return;
    return () => {
      if (!heading.current?.closest("section")?.contains(document.activeElement)) return;
      queueMicrotask(() => {
        if (document.activeElement !== document.body && document.activeElement?.isConnected) return;
        document.getElementById("conversation-draft")?.focus();
      });
    };
  }, [foreground, presentation, inlineTarget]);

  async function send(submission: QuestionFormSubmission) {
    if (inFlight.current || !connected) return;
    inFlight.current = true;
    setAttempt(submission);
    setAnswering(true);
    // Keep Retry submission mounted and focused; emptying it lets a repeated failure be announced.
    setError((current) => current && { message: "" });
    onAnswerStart(submission);
    try {
      const status = await submitQuestionForm(submission);
      if (status === "unknown") {
        setDismissible(true);
        // The owner announces this outcome with a toast.
        setError({ message: "The question outcome is unknown.", toasted: true });
      }
      onAnswerOutcome(status);
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : "Cannot answer the question.";
      setError({ message });
      // Off screen, the form's own alert cannot report the failure.
      if (!onScreen.current) onAnswerFailure(message);
    } finally {
      setAnswering(false);
      inFlight.current = false;
    }
  }

  function answer(response: QuestionFormResponse) {
    if (attempt) return;
    void send({
      sessionId: request.sessionId,
      id: request.id,
      submissionId: crypto.randomUUID(),
      response,
    });
  }

  if (!foreground || (presentation === "inline" && !inlineTarget)) return null;
  const errorText = error?.message && (
    <>
      <p>{error.message}</p>
      <p>The submission outcome may be unknown. Retry the same answer to check it.</p>
    </>
  );
  const panel = (
    <>
      <QuestionFormPanel
        request={request}
        draft={draft}
        onChange={setDraft}
        onSubmit={answer}
        disabled={answering || !connected || Boolean(attempt)}
        submitting={answering || Boolean(attempt)}
        contextExpanded={contextExpanded}
        dialogTitle={presentation === "modal"}
        headingRef={(element) => {
          heading.current = element;
          onHeading(element);
        }}
      >
        {presentation === "modal" && (
          <Button type="button" variant="outline" disabled={answering} onClick={onClose}>
            Handle later
          </Button>
        )}
      </QuestionFormPanel>
      {!connected && <p>Reconnect before answering this question.</p>}
      {error && (
        <div>
          <div role="alert">{!error.toasted && errorText}</div>
          {error.toasted && errorText}
          <Button
            type="button"
            disabled={!connected || answering}
            onClick={(event) => {
              keepFocus(event.currentTarget);
              if (attempt) void send(attempt);
            }}
          >
            Retry submission
          </Button>
          {dismissible && (
            <Button
              type="button"
              variant="outline"
              disabled={answering}
              onClick={(event) => {
                keepFocus(event.currentTarget);
                onDismiss();
              }}
            >
              Dismiss
            </Button>
          )}
        </div>
      )}
    </>
  );
  if (presentation === "inline")
    return inlineTarget
      ? createPortal(
          <div
            data-inline-question-session={request.sessionId}
            data-inline-question-id={request.id}
          >
            {panel}
          </div>,
          inlineTarget,
        )
      : null;
  if (!open) return null;
  return (
    <Dialog
      open
      onOpenChange={(next, details) => {
        if (next) return;
        if (!answering) onClose();
        else details.cancel();
      }}
    >
      <DialogContent
        initialFocus={heading}
        finalFocus={() =>
          returnFocus.current?.isConnected && !returnFocus.current.closest("[hidden]")
            ? returnFocus.current
            : document.getElementById("conversation-draft")
        }
        showCloseButton={false}
        className="max-h-[calc(100vh-2rem)] overflow-y-auto"
      >
        {panel}
      </DialogContent>
    </Dialog>
  );
}
