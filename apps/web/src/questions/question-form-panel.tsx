import { useId, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from "react";
import {
  questionFormEntries,
  type QuestionFormRequest,
  type QuestionFormResponse,
} from "contracts";
import { Button } from "@/components/ui/button";
import { DialogTitle } from "@/components/ui/dialog";
import { isUnhandledEscape } from "../escape-key";
import { handleActionShortcut } from "../action-shortcuts";
import { announceForeground } from "../feedback/foreground-announcement";
import { prepareQuestionFormResponse, type QuestionFormDraft } from "./question-form-draft";
import { QuestionFormFieldControl } from "./question-form-field";
import { questionAnswerText } from "./question-answer-text";
import { QuestionContext } from "./question-context";

export function QuestionFormPanel({
  request,
  draft,
  onChange,
  onSubmit,
  disabled,
  submitting = false,
  headingRef,
  dialogTitle = false,
  contextExpanded = true,
  children,
}: {
  request: QuestionFormRequest;
  draft: QuestionFormDraft;
  onChange: (draft: QuestionFormDraft) => void;
  onSubmit: (response: QuestionFormResponse) => void;
  disabled: boolean;
  submitting?: boolean;
  headingRef?: Ref<HTMLHeadingElement>;
  dialogTitle?: boolean;
  contextExpanded?: boolean;
  children?: ReactNode;
}) {
  const id = useId();
  const [review, setReview] = useState(false);
  const [confirming, setConfirming] = useState<"skip" | "cancel" | "decline">();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const content = useRef<HTMLElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const declineButton = useRef<HTMLButtonElement>(null);
  const reviewButton = useRef<HTMLButtonElement>(null);
  const submitButton = useRef<HTMLButtonElement>(null);
  const reviewIntro = useRef<HTMLParagraphElement>(null);
  const previous = useRef({ review, confirming });
  const fields = questionFormEntries(request.form);

  useLayoutEffect(() => {
    const focusLost =
      !document.activeElement?.isConnected || document.activeElement === document.body;
    if (confirming) back.current?.focus();
    else if (previous.current.confirming && focusLost) {
      const target =
        previous.current.confirming === "cancel"
          ? cancelButton
          : previous.current.confirming === "decline"
            ? declineButton
            : submitButton;
      target.current?.focus();
    } else if (!previous.current.review && review) reviewIntro.current?.focus();
    else if (
      previous.current.review &&
      !review &&
      (focusLost || document.activeElement === submitButton.current)
    )
      (reviewButton.current ?? submitButton.current)?.focus();
    previous.current = { review, confirming };
  }, [confirming, review]);

  function prepare(forReview = false, skipsConfirmed = false) {
    const result = prepareQuestionFormResponse(request.form, draft);
    if (result.status === "invalid") {
      setErrors(result.errors);
      setReview(false);
      setConfirming(undefined);
      requestAnimationFrame(() => {
        const invalid = content.current?.querySelector<HTMLElement>(
          '[aria-invalid="true"]:not(:disabled)',
        );
        // Focusing the already focused control would not read its error again.
        if (!invalid || invalid === document.activeElement)
          announceForeground(Object.values(result.errors).join(" "));
        else invalid.focus();
      });
      return;
    }
    setErrors({});
    if (forReview) {
      setReview(true);
      return;
    }
    if (!skipsConfirmed && result.skipped.length) {
      setConfirming("skip");
      return;
    }
    onSubmit(result.response);
  }

  const prepared = review ? prepareQuestionFormResponse(request.form, draft) : undefined;
  const reviewAnswers =
    prepared?.status === "ready" && prepared.response.outcome === "answered"
      ? prepared.response.answers
      : undefined;

  return (
    <section
      ref={content}
      aria-labelledby={`${id}-title`}
      data-action-shortcuts
      onKeyDown={(event) => {
        if (handleActionShortcut(event.nativeEvent, event.currentTarget)) return;
        if (!isUnhandledEscape(event.nativeEvent)) return;
        if (submitting) {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        if (confirming) setConfirming(undefined);
        else if (review) setReview(false);
        else return;
        event.preventDefault();
        event.stopPropagation();
      }}
    >
      {dialogTitle ? (
        <DialogTitle id={`${id}-title`} ref={headingRef} tabIndex={-1}>
          {request.form.message}
        </DialogTitle>
      ) : (
        <h2 id={`${id}-title`} ref={headingRef} tabIndex={-1}>
          {request.form.message}
        </h2>
      )}
      {request.form.context !== undefined && (
        <QuestionContext
          text={request.form.context}
          label="Question context"
          defaultExpanded={contextExpanded}
        />
      )}
      {review && (
        <p ref={reviewIntro} tabIndex={-1}>
          Review your answers before submitting.
        </p>
      )}
      {fields.map(([name, field]) =>
        reviewAnswers ? (
          <div key={name}>
            <h3>{field.title || name || "Question"}</h3>
            <p>{questionAnswerText(field, reviewAnswers[name]!)}</p>
            {"comment" in reviewAnswers[name]! && <p>Comment: {reviewAnswers[name]!.comment}</p>}
          </div>
        ) : (
          <QuestionFormFieldControl
            key={name}
            name={name}
            field={field}
            draft={draft[name]!}
            disabled={submitting}
            error={Object.hasOwn(errors, name) ? errors[name] : undefined}
            contextId={`${id}-title`}
            contextExpanded={contextExpanded}
            onChange={(next) => {
              onChange({ ...draft, [name]: next });
              setErrors((current) => {
                const remaining = { ...current };
                delete remaining[name];
                return remaining;
              });
            }}
          />
        ),
      )}
      {confirming && (
        <div>
          <p id={`${id}-confirmation`}>
            {confirming === "skip"
              ? "Submit with unanswered fields skipped?"
              : confirming === "decline"
                ? "Decline this question?"
                : "Cancel this question?"}
          </p>
          <Button
            ref={back}
            type="button"
            aria-keyshortcuts="Alt+C"
            disabled={submitting}
            aria-describedby={`${id}-confirmation`}
            onClick={() => setConfirming(undefined)}
          >
            Go back
          </Button>
          <Button
            type="button"
            aria-keyshortcuts={confirming === "skip" ? "Alt+S" : undefined}
            disabled={disabled}
            aria-describedby={`${id}-confirmation`}
            onClick={() => {
              if (confirming === "skip") prepare(false, true);
              else onSubmit({ outcome: confirming === "cancel" ? "cancelled" : "declined" });
            }}
          >
            {confirming === "skip"
              ? "Submit with skips"
              : confirming === "decline"
                ? "Confirm decline"
                : "Confirm cancellation"}
          </Button>
        </div>
      )}
      {!confirming && (
        <>
          <Button
            ref={cancelButton}
            type="button"
            variant="outline"
            aria-keyshortcuts="Alt+C"
            disabled={submitting}
            onClick={() => setConfirming("cancel")}
          >
            Cancel question
          </Button>
          <Button
            ref={declineButton}
            type="button"
            variant="outline"
            disabled={submitting}
            onClick={() => setConfirming("decline")}
          >
            Decline question
          </Button>
          {review ? (
            <Button
              type="button"
              variant="outline"
              disabled={submitting}
              onClick={() => setReview(false)}
            >
              Edit answers
            </Button>
          ) : fields.length > 1 ? (
            <Button
              ref={reviewButton}
              type="button"
              variant="outline"
              disabled={disabled}
              onClick={() => prepare(true)}
            >
              Review answers
            </Button>
          ) : null}
          <Button
            ref={submitButton}
            type="button"
            aria-keyshortcuts="Alt+S"
            disabled={disabled}
            onClick={() => prepare()}
          >
            Submit answers
          </Button>
        </>
      )}
      {children}
    </section>
  );
}
