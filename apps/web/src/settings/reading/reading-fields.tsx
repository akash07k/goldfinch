import { useState } from "react";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import type { ReadingDraft, ReadingErrors } from "./reading-draft";

const selectClass =
  "w-full rounded-md border border-input bg-transparent px-3 py-2 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none";

export function ReadingFields({
  value,
  onChange,
  errors,
  disabled,
}: {
  value: ReadingDraft;
  onChange: (value: ReadingDraft) => void;
  errors: ReadingErrors;
  disabled: boolean;
}) {
  const [retainRecentHours, setRetainRecentHours] = useState(false);
  // Keeps the field mounted while an invalid value is corrected in full-message mode.
  const [retainWordLimit, setRetainWordLimit] = useState(false);
  const showWordLimit =
    value.previewMode === "words" || Boolean(errors.previewWordLimit) || retainWordLimit;
  const showRecentHours =
    (value.previewTime === "relative" &&
      value.previewClockWithRelative &&
      value.previewClockExcludeRecent) ||
    Boolean(errors.previewClockRecentHours) ||
    retainRecentHours;
  return (
    <FieldGroup>
      <FieldSet>
        <FieldLegend>Message and label time</FieldLegend>
        <FieldGroup>
          <Field orientation="horizontal">
            <input
              id="preview-relative"
              type="checkbox"
              checked={value.previewTime === "relative"}
              disabled={disabled}
              onChange={(event) => {
                setRetainRecentHours(false);
                onChange({
                  ...value,
                  previewTime: event.currentTarget.checked ? "relative" : "clock",
                });
              }}
            />
            <FieldLabel htmlFor="preview-relative">
              Use relative time (otherwise local time)
            </FieldLabel>
          </Field>
          {value.previewTime === "relative" && (
            <Field orientation="horizontal">
              <input
                id="preview-clock-with-relative"
                type="checkbox"
                checked={value.previewClockWithRelative}
                disabled={disabled}
                onChange={(event) => {
                  setRetainRecentHours(false);
                  onChange({ ...value, previewClockWithRelative: event.currentTarget.checked });
                }}
              />
              <FieldLabel htmlFor="preview-clock-with-relative">
                Also announce local time
              </FieldLabel>
            </Field>
          )}
          {value.previewTime === "relative" && value.previewClockWithRelative && (
            <Field orientation="horizontal">
              <input
                id="preview-clock-exclude-recent"
                type="checkbox"
                checked={value.previewClockExcludeRecent}
                disabled={disabled}
                onChange={(event) => {
                  setRetainRecentHours(false);
                  onChange({ ...value, previewClockExcludeRecent: event.currentTarget.checked });
                }}
              />
              <FieldLabel htmlFor="preview-clock-exclude-recent">
                Exclude local time for recent messages
              </FieldLabel>
            </Field>
          )}
          {showRecentHours && (
            <Field data-invalid={Boolean(errors.previewClockRecentHours)}>
              <FieldLabel htmlFor="preview-clock-recent-hours">
                Recent message interval (hours)
              </FieldLabel>
              <Input
                id="preview-clock-recent-hours"
                type="number"
                min={0}
                step="any"
                value={value.previewClockRecentHours}
                disabled={disabled}
                aria-invalid={Boolean(errors.previewClockRecentHours)}
                aria-describedby={
                  errors.previewClockRecentHours ? "preview-clock-hours-error" : undefined
                }
                onChange={(event) => {
                  if (
                    value.previewTime !== "relative" ||
                    !value.previewClockWithRelative ||
                    !value.previewClockExcludeRecent
                  )
                    setRetainRecentHours(true);
                  onChange({ ...value, previewClockRecentHours: event.currentTarget.value });
                }}
              />
              {errors.previewClockRecentHours && (
                <FieldDescription id="preview-clock-hours-error">
                  {errors.previewClockRecentHours}
                </FieldDescription>
              )}
            </Field>
          )}
        </FieldGroup>
      </FieldSet>
      <Field>
        <FieldLabel htmlFor="preview-mode">Message preview</FieldLabel>
        <NativeSelect
          id="preview-mode"
          className={selectClass}
          value={value.previewMode}
          disabled={disabled}
          onChange={(event) => {
            const previewMode = event.currentTarget.value;
            setRetainWordLimit(false);
            if (previewMode === "words" || previewMode === "full")
              onChange({ ...value, previewMode });
          }}
        >
          <option value="words">Limited preview</option>
          <option value="full">Full message</option>
        </NativeSelect>
      </Field>
      {showWordLimit && (
        <>
          <Field data-invalid={Boolean(errors.previewWordLimit)}>
            <FieldLabel htmlFor="preview-words">Preview limit (words)</FieldLabel>
            <Input
              id="preview-words"
              type="number"
              min={1}
              step={1}
              value={value.previewWordLimit}
              disabled={disabled}
              aria-invalid={Boolean(errors.previewWordLimit)}
              aria-describedby={errors.previewWordLimit ? "preview-words-error" : undefined}
              onChange={(event) => {
                if (value.previewMode === "full") setRetainWordLimit(true);
                onChange({ ...value, previewWordLimit: event.currentTarget.value });
              }}
            />
            {errors.previewWordLimit && (
              <FieldDescription id="preview-words-error">
                {errors.previewWordLimit}
              </FieldDescription>
            )}
          </Field>
          <Field orientation="horizontal">
            <input
              id="announce-word-count"
              type="checkbox"
              checked={value.announceWordCount}
              disabled={disabled}
              onChange={(event) =>
                onChange({ ...value, announceWordCount: event.currentTarget.checked })
              }
            />
            <FieldLabel htmlFor="announce-word-count">Announce total word count</FieldLabel>
          </Field>
        </>
      )}
      <Field data-invalid={Boolean(errors.transcriptLoadSize)}>
        <FieldLabel htmlFor="transcript-load-size">Transcript load size (messages)</FieldLabel>
        <Input
          id="transcript-load-size"
          type="number"
          min={1}
          step={1}
          value={value.transcriptLoadSize}
          disabled={disabled}
          aria-invalid={Boolean(errors.transcriptLoadSize)}
          aria-describedby={errors.transcriptLoadSize ? "transcript-load-size-error" : undefined}
          onChange={(event) =>
            onChange({ ...value, transcriptLoadSize: event.currentTarget.value })
          }
        />
        {errors.transcriptLoadSize && (
          <FieldDescription id="transcript-load-size-error">
            {errors.transcriptLoadSize}
          </FieldDescription>
        )}
      </Field>
      <Field orientation="horizontal">
        <input
          id="respect-pi-reasoning-visibility"
          type="checkbox"
          checked={value.respectPiReasoningVisibility}
          disabled={disabled}
          onChange={(event) =>
            onChange({ ...value, respectPiReasoningVisibility: event.currentTarget.checked })
          }
        />
        <FieldLabel htmlFor="respect-pi-reasoning-visibility">
          Follow Pi's configured reasoning visibility
        </FieldLabel>
      </Field>
      <Field>
        <FieldLabel htmlFor="heading-levels">Markdown heading levels</FieldLabel>
        <NativeSelect
          id="heading-levels"
          className={selectClass}
          value={value.headingLevels}
          disabled={disabled}
          onChange={(event) => {
            const headingLevels = event.currentTarget.value;
            if (headingLevels === "nested" || headingLevels === "authored")
              onChange({ ...value, headingLevels });
          }}
        >
          <option value="nested">Below the message heading</option>
          <option value="authored">Keep authored levels</option>
        </NativeSelect>
      </Field>
      <Field data-invalid={Boolean(errors.doublePressIntervalMs)}>
        <FieldLabel htmlFor="double-press-interval">
          Double-press interval (milliseconds)
        </FieldLabel>
        <Input
          id="double-press-interval"
          type="number"
          min={0}
          step="any"
          value={value.doublePressIntervalMs}
          disabled={disabled}
          aria-invalid={Boolean(errors.doublePressIntervalMs)}
          aria-describedby={
            errors.doublePressIntervalMs ? "double-press-interval-error" : undefined
          }
          onChange={(event) =>
            onChange({ ...value, doublePressIntervalMs: event.currentTarget.value })
          }
        />
        {errors.doublePressIntervalMs && (
          <FieldDescription id="double-press-interval-error">
            {errors.doublePressIntervalMs}
          </FieldDescription>
        )}
      </Field>
    </FieldGroup>
  );
}
