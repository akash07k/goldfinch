import { useId, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from "react";
import type { InputRequest, QuestionResponse } from "contracts";
import { Button } from "@/components/ui/button";
import { DialogTitle } from "@/components/ui/dialog";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { isUnhandledEscape } from "../escape-key";
import { handleActionShortcut } from "../action-shortcuts";
import type { QuestionDraft } from "./question-draft";

type Request = Extract<InputRequest, { method: "question" }>;

export function QuestionPanel({
  request,
  answers,
  onChange,
  onSubmit,
  onCancel,
  disabled,
  submitting = false,
  headingRef,
  dialogTitle = false,
  children,
}: {
  request: Request;
  answers: QuestionDraft;
  onChange: (answers: QuestionDraft) => void;
  onSubmit: (response: QuestionResponse) => void;
  onCancel: () => void;
  disabled: boolean;
  submitting?: boolean;
  headingRef?: Ref<HTMLHeadingElement>;
  dialogTitle?: boolean;
  children?: ReactNode;
}) {
  const id = useId();
  const [review, setReview] = useState(false);
  const [confirming, setConfirming] = useState<"skip" | "cancel">();
  const [invalidComment, setInvalidComment] = useState<{ index: number }>();
  const back = useRef<HTMLButtonElement>(null);
  const submitButton = useRef<HTMLButtonElement>(null);
  const reviewButton = useRef<HTMLButtonElement>(null);
  const reviewIntro = useRef<HTMLParagraphElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const previous = useRef({ review, confirming });
  const responseAnswers = answers.map((answer, index) => {
    const custom =
      request.questions[index]!.kind === "single" && !answer.customSelected ? "" : answer.custom;
    return {
      selected: answer.selected,
      custom,
      comment: answer.comment,
      skipped: !answer.selected.length && !custom.trim(),
    };
  });
  useLayoutEffect(() => {
    if (confirming) back.current?.focus();
    else if (
      (previous.current.confirming || previous.current.review !== review) &&
      (!document.activeElement?.isConnected || document.activeElement === document.body)
    ) {
      const target =
        previous.current.confirming === "cancel"
          ? cancelButton
          : !previous.current.review && review
            ? reviewIntro
            : previous.current.review && !review
              ? reviewButton
              : submitButton;
      target.current?.focus();
    } else if (
      previous.current.review &&
      !review &&
      document.activeElement === submitButton.current
    ) {
      reviewButton.current?.focus();
    }
    previous.current = { review, confirming };
  }, [confirming, review]);

  useLayoutEffect(() => {
    if (invalidComment)
      document.getElementById(`${id}-question-${invalidComment.index}-comment`)?.focus();
  }, [id, invalidComment]);

  function update(index: number, patch: Partial<QuestionDraft[number]>) {
    if (invalidComment?.index === index) setInvalidComment(undefined);
    onChange(
      answers.map((answer, current) => (current === index ? { ...answer, ...patch } : answer)),
    );
  }

  function prepare(forReview = false, skipsConfirmed = false) {
    const invalid = responseAnswers.findIndex(
      (answer) => !answer.selected.length && !answer.custom.trim() && answer.comment.trim(),
    );
    if (invalid !== -1) {
      setInvalidComment({ index: invalid });
      setConfirming(undefined);
      setReview(false);
      return;
    }
    setInvalidComment(undefined);
    if (forReview) {
      setReview(true);
      return;
    }
    if (!skipsConfirmed && responseAnswers.some((answer) => answer.skipped)) {
      setConfirming("skip");
      return;
    }
    onSubmit({ answers: responseAnswers });
  }

  return (
    <section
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
          {request.title}
        </DialogTitle>
      ) : (
        <h2 id={`${id}-title`} ref={headingRef} tabIndex={-1}>
          {request.title}
        </h2>
      )}
      {review && (
        <p ref={reviewIntro} tabIndex={-1}>
          Review your answers before submitting.
        </p>
      )}
      {request.questions.map((question, index) => {
        const answer = answers[index]!;
        const response = responseAnswers[index]!;
        const questionId = `${id}-question-${index}`;
        let otherLabel = "Other (custom answer)";
        let otherNumber = 1;
        while (
          question.kind === "single" &&
          question.options.some((option) => option.label === otherLabel)
        )
          otherLabel = `Other (custom answer ${++otherNumber})`;
        return (
          <div key={questionId}>
            <h3 id={questionId}>
              Question {index + 1} of {request.questions.length}: {question.question}
            </h3>
            {question.context && <p>{question.context}</p>}
            {review ? (
              <>
                {response.selected.length > 0 && <p>Selected: {response.selected.join(", ")}</p>}
                {response.custom.trim() && <p>Custom answer: {response.custom}</p>}
                {response.comment.trim() && <p>Comment: {response.comment}</p>}
                {response.skipped && <p>Skipped</p>}
              </>
            ) : (
              <FieldGroup>
                {question.kind !== "text" && (
                  <FieldSet>
                    <FieldLegend>
                      {question.question} - Choose {question.kind === "single" ? "one" : "any"}
                    </FieldLegend>
                    {question.options.map((option, optionIndex) => {
                      const optionId = `${questionId}-option-${optionIndex}`;
                      return (
                        <Field key={optionId} orientation="horizontal">
                          <input
                            id={optionId}
                            type={question.kind === "single" ? "radio" : "checkbox"}
                            name={questionId}
                            disabled={submitting}
                            checked={answer.selected.includes(option.label)}
                            aria-label={
                              question.kind === "single"
                                ? `Option: ${option.label}${option.recommended ? " (Recommended)" : ""}`
                                : undefined
                            }
                            aria-describedby={
                              [
                                option.description ? `${optionId}-description` : "",
                                question.kind === "single" &&
                                !answer.customSelected &&
                                answer.selected.includes(option.label) &&
                                answer.custom.trim()
                                  ? `${questionId}-custom-inactive`
                                  : "",
                              ]
                                .filter(Boolean)
                                .join(" ") || undefined
                            }
                            onChange={(event) => {
                              const selected =
                                question.kind === "single"
                                  ? [option.label]
                                  : event.currentTarget.checked
                                    ? [...answer.selected, option.label]
                                    : answer.selected.filter((label) => label !== option.label);
                              update(index, {
                                selected,
                                ...(question.kind === "single" ? { customSelected: false } : {}),
                              });
                            }}
                          />
                          <div>
                            <FieldLabel htmlFor={optionId}>
                              {option.label}
                              {option.recommended ? " (Recommended)" : ""}
                            </FieldLabel>
                            {option.description && (
                              <p id={`${optionId}-description`}>{option.description}</p>
                            )}
                          </div>
                        </Field>
                      );
                    })}
                    {question.kind === "single" && (
                      <Field orientation="horizontal">
                        <input
                          id={`${questionId}-other`}
                          type="radio"
                          name={questionId}
                          aria-label={`Custom answer: ${otherLabel}`}
                          disabled={submitting}
                          checked={answer.customSelected}
                          onChange={() => update(index, { selected: [], customSelected: true })}
                        />
                        <FieldLabel htmlFor={`${questionId}-other`}>{otherLabel}</FieldLabel>
                      </Field>
                    )}
                  </FieldSet>
                )}
                <Field>
                  <FieldLabel htmlFor={`${questionId}-custom`}>
                    {question.kind === "text" ? "Answer" : "Custom answer"} (Question {index + 1})
                  </FieldLabel>
                  <Textarea
                    id={`${questionId}-custom`}
                    value={answer.custom}
                    disabled={submitting || (question.kind === "single" && !answer.customSelected)}
                    aria-describedby={
                      question.kind === "single" && !answer.customSelected
                        ? `${questionId}-custom-inactive`
                        : undefined
                    }
                    onChange={(event) => update(index, { custom: event.currentTarget.value })}
                  />
                  {question.kind === "single" && !answer.customSelected && (
                    <FieldDescription id={`${questionId}-custom-inactive`}>
                      {answer.custom.trim()
                        ? "This custom answer is not selected and will not be submitted. Select Other to use it."
                        : "Select Other to enter a custom answer."}
                    </FieldDescription>
                  )}
                </Field>
                {question.kind !== "text" && (
                  <Field>
                    <FieldLabel htmlFor={`${questionId}-comment`}>
                      Comment (Question {index + 1})
                    </FieldLabel>
                    <Textarea
                      id={`${questionId}-comment`}
                      value={answer.comment}
                      disabled={submitting}
                      aria-invalid={invalidComment?.index === index || undefined}
                      aria-describedby={invalidComment?.index === index ? `${id}-error` : undefined}
                      onChange={(event) => update(index, { comment: event.currentTarget.value })}
                    />
                  </Field>
                )}
              </FieldGroup>
            )}
          </div>
        );
      })}
      {invalidComment && (
        <p id={`${id}-error`}>Add an answer or remove its comment before continuing.</p>
      )}
      {confirming && (
        <div>
          <p id={`${id}-confirmation`}>
            {confirming === "skip"
              ? "Submit with unanswered questions skipped?"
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
            disabled={disabled}
            aria-describedby={`${id}-confirmation`}
            onClick={() => (confirming === "skip" ? prepare(false, true) : onCancel())}
          >
            {confirming === "skip" ? "Submit with skips" : "Confirm cancellation"}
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
          {review ? (
            <Button
              key="edit"
              type="button"
              variant="outline"
              disabled={submitting}
              onClick={() => setReview(false)}
            >
              Edit answers
            </Button>
          ) : request.questions.length > 1 ? (
            <Button
              key="review"
              ref={reviewButton}
              type="button"
              variant="outline"
              disabled={disabled}
              onClick={() => prepare(true)}
            >
              Review answers
            </Button>
          ) : null}
          <Button ref={submitButton} type="button" disabled={disabled} onClick={() => prepare()}>
            Submit answers
          </Button>
        </>
      )}
      {children}
    </section>
  );
}
