import { useId } from "react";
import { questionFormOptions, type QuestionFormAnswer, type QuestionFormField } from "contracts";
import { Button } from "@/components/ui/button";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { announceForeground } from "../feedback/foreground-announcement";
import type { QuestionFormDraft } from "./question-form-draft";
import { QuestionContext } from "./question-context";

type DraftField = QuestionFormDraft[string];

export function QuestionFormFieldControl({
  name,
  field,
  draft,
  onChange,
  error,
  disabled,
  contextId,
  contextExpanded = true,
}: {
  name: string;
  field: QuestionFormField;
  draft: DraftField;
  onChange: (draft: DraftField) => void;
  error?: string;
  disabled: boolean;
  contextId?: string;
  contextExpanded?: boolean;
}) {
  const id = useId();
  const title = field.title || name || "Question";
  const options = questionFormOptions(field);
  let customOptionLabel = "Other (custom answer)";
  let customOptionNumber = 1;
  while (options?.some((option) => option.label === customOptionLabel))
    customOptionLabel = `Other (custom answer ${++customOptionNumber})`;
  const answer = draft.answer;
  const strict = field.validation?.strict === true;
  const descriptionId = field.description ? `${id}-description` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  // A comment is only at fault when it has no answer to go with it.
  const commentInvalid =
    Boolean(error) &&
    Boolean(draft.comment) &&
    draft.numericText === undefined &&
    (!answer || answer.kind === "skipped");
  // The question and field description are read once, on the group, not on every control.
  const groupDescribedBy = [contextId, descriptionId].filter(Boolean).join(" ") || undefined;
  const customText = draft.customText ?? (answer?.kind === "custom" ? answer.text : "");
  const setAnswer = (next: QuestionFormAnswer) =>
    onChange({
      ...draft,
      ...(answer?.kind === "custom" ? { customText: answer.text } : {}),
      answer: next,
      numericText: undefined,
    });
  const customSelected = answer?.kind === "custom";
  const selectCustom = () => setAnswer({ kind: "custom", text: customText });
  const customControl = (
    <Field>
      <FieldLabel htmlFor={`${id}-custom`}>Custom answer</FieldLabel>
      <Textarea
        id={`${id}-custom`}
        value={customText}
        disabled={disabled}
        aria-describedby={errorId}
        aria-invalid={Boolean(error)}
        onChange={(event) => {
          const text = event.currentTarget.value;
          onChange({
            ...draft,
            answer: { kind: "custom", text },
            customText: text,
            numericText: undefined,
          });
        }}
      />
    </Field>
  );
  const customOption = !strict && (
    <Field orientation="horizontal">
      <input
        id={`${id}-other`}
        type="radio"
        name={id}
        checked={customSelected}
        disabled={disabled}
        aria-describedby={errorId}
        aria-invalid={Boolean(error)}
        onChange={selectCustom}
      />
      <FieldLabel htmlFor={`${id}-other`}>{customOptionLabel}</FieldLabel>
    </Field>
  );

  return (
    <FieldSet aria-describedby={groupDescribedBy}>
      <FieldLegend>
        {title}
        {field.validation?.required ? " (Required)" : ""}
      </FieldLegend>
      {field.description && (
        <FieldDescription id={descriptionId}>{field.description}</FieldDescription>
      )}
      {field.context !== undefined && (
        <QuestionContext
          text={field.context}
          label={`Context for ${title}`}
          defaultExpanded={contextExpanded}
        />
      )}
      <FieldGroup>
        {field.type === "string" && !options && (
          <Field data-invalid={Boolean(error)}>
            <FieldLabel htmlFor={`${id}-text`}>Answer</FieldLabel>
            <Textarea
              id={`${id}-text`}
              value={
                answer?.kind === "value" && typeof answer.value === "string" ? answer.value : ""
              }
              disabled={disabled}
              aria-describedby={errorId}
              aria-invalid={Boolean(error)}
              onChange={(event) => setAnswer({ kind: "value", value: event.currentTarget.value })}
            />
            <Button
              type="button"
              variant="outline"
              disabled={disabled}
              onClick={() => {
                setAnswer({ kind: "value", value: "" });
                announceForeground("Empty value selected.");
              }}
            >
              Answer with an empty value
            </Button>
          </Field>
        )}
        {field.type === "string" && options && (
          <>
            {options.map((option, index) => {
              const optionId = `${id}-option-${index}`;
              return (
                <Field key={option.value} orientation="horizontal">
                  <input
                    id={optionId}
                    type="radio"
                    name={id}
                    checked={answer?.kind === "selected" && answer.value === option.value}
                    disabled={disabled}
                    aria-describedby={
                      [errorId, option.description ? `${optionId}-description` : undefined]
                        .filter(Boolean)
                        .join(" ") || undefined
                    }
                    aria-invalid={Boolean(error)}
                    onChange={() => setAnswer({ kind: "selected", value: option.value })}
                  />
                  <div>
                    <FieldLabel htmlFor={optionId}>
                      {option.label}
                      {option.recommended ? " (Recommended)" : ""}
                    </FieldLabel>
                    {option.description && (
                      <FieldDescription id={`${optionId}-description`}>
                        {option.description}
                      </FieldDescription>
                    )}
                  </div>
                </Field>
              );
            })}
            {customOption}
            {!strict && customControl}
          </>
        )}
        {field.type === "boolean" && (
          <>
            {[true, false].map((value) => (
              <Field key={String(value)} orientation="horizontal">
                <input
                  id={`${id}-${String(value)}`}
                  type="radio"
                  name={id}
                  checked={answer?.kind === "value" && answer.value === value}
                  disabled={disabled}
                  aria-describedby={errorId}
                  aria-invalid={Boolean(error)}
                  onChange={() => setAnswer({ kind: "value", value })}
                />
                <FieldLabel htmlFor={`${id}-${String(value)}`}>{value ? "Yes" : "No"}</FieldLabel>
              </Field>
            ))}
            {customOption}
            {!strict && customControl}
          </>
        )}
        {(field.type === "number" || field.type === "integer") && (
          <>
            <Field orientation="horizontal">
              <input
                id={`${id}-number-mode`}
                type="radio"
                name={id}
                checked={
                  draft.numericText !== undefined ||
                  (answer?.kind === "value" && typeof answer.value === "number")
                }
                disabled={disabled}
                aria-describedby={errorId}
                aria-invalid={Boolean(error)}
                onChange={() =>
                  onChange({
                    ...draft,
                    ...(answer?.kind === "custom" ? { customText: answer.text } : {}),
                    answer:
                      answer?.kind === "value" && typeof answer.value === "number"
                        ? answer
                        : undefined,
                    numericText:
                      answer?.kind === "value" && typeof answer.value === "number"
                        ? String(answer.value)
                        : "",
                  })
                }
              />
              <FieldLabel htmlFor={`${id}-number-mode`}>Number</FieldLabel>
            </Field>
            <Field>
              <FieldLabel htmlFor={`${id}-number`}>Numeric answer</FieldLabel>
              <Input
                id={`${id}-number`}
                type="number"
                step={field.type === "integer" ? "1" : "any"}
                value={
                  draft.numericText ??
                  (answer?.kind === "value" && typeof answer.value === "number"
                    ? String(answer.value)
                    : "")
                }
                disabled={disabled}
                aria-describedby={errorId}
                aria-invalid={Boolean(error)}
                onChange={(event) => {
                  const text = event.currentTarget.value;
                  const value = event.currentTarget.valueAsNumber;
                  onChange({
                    ...draft,
                    ...(answer?.kind === "custom" ? { customText: answer.text } : {}),
                    numericText: text,
                    answer: Number.isFinite(value) ? { kind: "value", value } : undefined,
                  });
                }}
              />
            </Field>
            {customOption}
            {!strict && customControl}
          </>
        )}
        {field.type === "array" && options && (
          <>
            {[
              ...options,
              ...(answer?.kind === "multi" ? answer.values : [])
                .filter((value) => !options.some((option) => option.value === value))
                .map((value) => ({ value, label: value })),
            ].map((option, index) => {
              const optionId = `${id}-option-${index}`;
              const selected = answer?.kind === "multi" ? answer.values : [];
              return (
                <Field key={option.value} orientation="horizontal">
                  <input
                    id={optionId}
                    type="checkbox"
                    checked={selected.includes(option.value)}
                    disabled={disabled}
                    aria-describedby={
                      [
                        errorId,
                        "description" in option && option.description
                          ? `${optionId}-description`
                          : undefined,
                      ]
                        .filter(Boolean)
                        .join(" ") || undefined
                    }
                    aria-invalid={Boolean(error)}
                    onChange={(event) =>
                      setAnswer({
                        kind: "multi",
                        values: event.currentTarget.checked
                          ? [...selected, option.value]
                          : selected.filter((value) => value !== option.value),
                        ...(answer?.kind === "multi" && answer.custom !== undefined
                          ? { custom: answer.custom }
                          : {}),
                      })
                    }
                  />
                  <div>
                    <FieldLabel htmlFor={optionId}>
                      {option.label}
                      {"recommended" in option && option.recommended ? " (Recommended)" : ""}
                    </FieldLabel>
                    {"description" in option && typeof option.description === "string" && (
                      <FieldDescription id={`${optionId}-description`}>
                        {option.description}
                      </FieldDescription>
                    )}
                  </div>
                </Field>
              );
            })}
            <Button
              type="button"
              variant="outline"
              disabled={disabled}
              onClick={() => {
                setAnswer({
                  kind: "multi",
                  values: [],
                  ...(answer?.kind === "multi" && answer.custom !== undefined
                    ? { custom: answer.custom }
                    : {}),
                });
                announceForeground("No options selected.");
              }}
            >
              Select no options
            </Button>
            {!strict && (
              <Field>
                <FieldLabel htmlFor={`${id}-multi-custom`}>Additional custom answer</FieldLabel>
                <Textarea
                  id={`${id}-multi-custom`}
                  value={answer?.kind === "multi" ? (answer.custom ?? "") : ""}
                  disabled={disabled}
                  aria-describedby={errorId}
                  aria-invalid={Boolean(error)}
                  onChange={(event) =>
                    setAnswer({
                      kind: "multi",
                      values: answer?.kind === "multi" ? answer.values : [],
                      custom: event.currentTarget.value,
                    })
                  }
                />
              </Field>
            )}
          </>
        )}
        {field.allowComment && (
          <Field>
            <FieldLabel htmlFor={`${id}-comment`}>Comment</FieldLabel>
            <Textarea
              id={`${id}-comment`}
              value={draft.comment ?? ""}
              disabled={disabled}
              aria-describedby={errorId}
              aria-invalid={commentInvalid}
              onChange={(event) => onChange({ ...draft, comment: event.currentTarget.value })}
            />
          </Field>
        )}
        {!field.validation?.required && (
          <Button
            type="button"
            variant="outline"
            disabled={disabled}
            onClick={() => {
              setAnswer({ kind: "skipped" });
              announceForeground("Field skipped.");
            }}
          >
            Skip field
          </Button>
        )}
        {answer?.kind === "skipped" && <p>Skipped</p>}
        {answer?.kind === "value" && answer.value === "" && <p>Empty value</p>}
        {answer?.kind === "multi" && !answer.values.length && answer.custom === undefined && (
          <p>No options selected</p>
        )}
        {/* Not FieldError: its alert role repeats what aria-describedby already reads. */}
        {error && (
          <p id={errorId} className="text-sm font-normal text-destructive">
            {error}
          </p>
        )}
      </FieldGroup>
    </FieldSet>
  );
}
