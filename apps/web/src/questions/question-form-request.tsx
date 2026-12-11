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
  inlineTarget,
  open,
  returnFocus,
  onHeading,
  onClose,
  onAnswerStart,
  onAnswerOutcome,
  onAnswerFailure,
}: {
  request: QuestionFormRequest;
  foreground: boolean;
  connected: boolean;
  presentation: QuestionPresentation;
  inlineTarget: HTMLElement | null;
  open: boolean;
  returnFocus: RefObject<HTMLElement | null>;
  onHeading: (heading: HTMLHeadingElement | null) => void;
  onClose: () => void;
  onAnswerStart: (submission: QuestionFormSubmission) => void;
  onAnswerOutcome: (status: QuestionFormSubmissionResult["status"]) => void;
  onAnswerFailure: (message: string) => void;
}) {
  const [draft, setDraft] = useState(() => createQuestionFormDraft(request.form));
  const [attempt, setAttempt] = useState<QuestionFormSubmission>();
  const [answering, setAnswering] = useState(false);
  const [error, setError] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const inFlight = useRef(false);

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
    setError("");
    onAnswerStart(submission);
    try {
      const status = await submitQuestionForm(submission);
      if (status === "unknown") setError("The question outcome is unknown.");
      onAnswerOutcome(status);
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : "Cannot answer the question.";
      setError(message);
      onAnswerFailure(message);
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
  const panel = (
    <>
      <QuestionFormPanel
        request={request}
        draft={draft}
        onChange={setDraft}
        onSubmit={answer}
        disabled={answering || !connected || Boolean(attempt)}
        submitting={answering || Boolean(attempt)}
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
        <div role="alert">
          <p>{error}</p>
          <p>The submission outcome may be unknown. Retry the same answer to check it.</p>
          <Button
            type="button"
            disabled={!connected || answering}
            onClick={() => attempt && void send(attempt)}
          >
            Retry submission
          </Button>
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
