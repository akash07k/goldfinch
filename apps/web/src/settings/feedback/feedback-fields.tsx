import { useState } from "react";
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
import { NativeSelect } from "@/components/ui/native-select";
import { maxGenerationSoundPauseMs, type WorkingMessageStyle } from "contracts";
import type { FeedbackDraft, FeedbackErrors } from "./feedback-draft";
import { useSoundPreview } from "./use-sound-preview";

const eventLabels = {
  submission: "Message submission",
  thinking: "Thinking",
  tools: "Tools",
  toolInterrupted: "Interrupted tools",
  queue: "Queued messages",
  completion: "Completion",
  error: "Errors",
  input: "Input requests",
} as const;
const eventSounds = {
  submission: [["submission", "message submission"]],
  thinking: [["thinking", "thinking"]],
  tools: [
    ["tool-start", "tool start"],
    ["tool-finish", "tool finish"],
  ],
  toolInterrupted: [["tool-interrupted", "interrupted tool"]],
  queue: [["queue", "queued message"]],
  completion: [
    ["completion", "completion"],
    ["stopped", "stopped"],
  ],
  error: [["error", "error"]],
  input: [["input", "input request"]],
} as const;
const selectClass =
  "w-full rounded-md border border-input bg-transparent px-3 py-2 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none";
const workingStyleLabels: Record<WorkingMessageStyle, string> = {
  mixed: "Mixed (all styles)",
  finch: "Finch",
  energetic: "Energetic",
  witty: "Witty",
  calm: "Calm",
  space: "Space",
  kitchen: "Kitchen",
  detective: "Detective",
  romantic: "Romantic",
  mischievous: "Mischievous",
  plain: "Plain",
};
const workingStyles = Object.keys(workingStyleLabels) as WorkingMessageStyle[];

export function FeedbackFields({
  value,
  onChange,
  errors,
  themes,
  disabled,
  active,
}: {
  value: FeedbackDraft;
  onChange: (value: FeedbackDraft) => void;
  errors: FeedbackErrors;
  themes: string[] | undefined;
  disabled: boolean;
  active: boolean;
}) {
  const [retainPause, setRetainPause] = useState(false);
  const { playing, preview } = useSoundPreview(active);
  function previewButton(
    cue: (typeof eventSounds)[keyof typeof eventSounds][number][0] | "generation",
    name: string,
  ) {
    const label = `${playing === cue ? "Stop" : "Preview"} ${name} sound`;
    return (
      <Field key={cue} orientation="horizontal">
        <Button
          type="button"
          variant="outline"
          disabled={!active || (disabled && playing !== cue)}
          onClick={() => preview(cue, value.soundTheme)}
        >
          {label}
        </Button>
      </Field>
    );
  }
  const selectedThemeMissing =
    themes !== undefined && value.soundTheme !== "" && !themes.includes(value.soundTheme);
  return (
    <FieldGroup>
      <Field orientation="horizontal">
        <input
          id="sound-muted"
          type="checkbox"
          checked={value.soundMuted}
          disabled={disabled}
          onChange={(event) => onChange({ ...value, soundMuted: event.currentTarget.checked })}
        />
        <FieldLabel htmlFor="sound-muted">Mute sounds by default</FieldLabel>
      </Field>
      <Field orientation="horizontal">
        <input
          id="progress-speech-muted"
          type="checkbox"
          checked={value.progressSpeechMuted}
          disabled={disabled}
          onChange={(event) =>
            onChange({ ...value, progressSpeechMuted: event.currentTarget.checked })
          }
        />
        <FieldLabel htmlFor="progress-speech-muted">Mute progress speech by default</FieldLabel>
      </Field>
      {(Object.keys(eventLabels) as Array<keyof typeof eventLabels>).map((event) => (
        <FieldSet key={event}>
          <FieldLegend variant="label">{eventLabels[event]}</FieldLegend>
          <FieldGroup data-slot="checkbox-group">
            {(["speech", "sound"] as const).map((channel) => (
              <Field key={channel} orientation="horizontal">
                <input
                  id={`feedback-${event}-${channel}`}
                  type="checkbox"
                  checked={value.events[event][channel]}
                  disabled={disabled}
                  onChange={(change) =>
                    onChange({
                      ...value,
                      events: {
                        ...value.events,
                        [event]: {
                          ...value.events[event],
                          [channel]: change.currentTarget.checked,
                        },
                      },
                    })
                  }
                />
                <FieldLabel htmlFor={`feedback-${event}-${channel}`}>
                  {channel === "speech" ? "Speech" : "Sound"}
                </FieldLabel>
              </Field>
            ))}
            {eventSounds[event].map(([cue, name]) => previewButton(cue, name))}
          </FieldGroup>
        </FieldSet>
      ))}
      <Field orientation="horizontal">
        <input
          id="periodic-status"
          type="checkbox"
          checked={value.periodicStatus}
          disabled={disabled}
          onChange={(event) => onChange({ ...value, periodicStatus: event.currentTarget.checked })}
        />
        <FieldLabel htmlFor="periodic-status">Periodic status announcements</FieldLabel>
      </Field>
      <Field data-invalid={Boolean(errors.periodicIntervalSeconds)}>
        <FieldLabel htmlFor="periodic-interval">Periodic status interval (seconds)</FieldLabel>
        <Input
          id="periodic-interval"
          type="number"
          min={0}
          step="any"
          value={value.periodicIntervalSeconds}
          disabled={disabled}
          aria-invalid={Boolean(errors.periodicIntervalSeconds)}
          aria-describedby={errors.periodicIntervalSeconds ? "periodic-interval-error" : undefined}
          onChange={(event) =>
            onChange({ ...value, periodicIntervalSeconds: event.currentTarget.value })
          }
        />
        {errors.periodicIntervalSeconds && (
          <FieldDescription id="periodic-interval-error">
            {errors.periodicIntervalSeconds}
          </FieldDescription>
        )}
      </Field>
      <Field>
        <FieldLabel htmlFor="working-message-style">Working message style</FieldLabel>
        <NativeSelect
          id="working-message-style"
          className={selectClass}
          value={value.workingMessageStyle}
          disabled={disabled}
          onChange={(event) => {
            const workingMessageStyle = workingStyles.find(
              (style) => style === event.currentTarget.value,
            );
            if (workingMessageStyle) onChange({ ...value, workingMessageStyle });
          }}
        >
          {workingStyles.map((style) => (
            <option key={style} value={style}>
              {workingStyleLabels[style]}
            </option>
          ))}
        </NativeSelect>
      </Field>
      <Field orientation="horizontal">
        <input
          id="input-countdown"
          type="checkbox"
          checked={value.inputCountdown}
          disabled={disabled}
          onChange={(event) => onChange({ ...value, inputCountdown: event.currentTarget.checked })}
        />
        <FieldLabel htmlFor="input-countdown">Show timed input countdown</FieldLabel>
      </Field>
      <Field data-invalid={Boolean(errors.inputWarningSeconds)}>
        <FieldLabel htmlFor="input-warning-seconds">Timed input warning times (seconds)</FieldLabel>
        <Input
          id="input-warning-seconds"
          value={value.inputWarningSeconds}
          disabled={disabled}
          aria-invalid={Boolean(errors.inputWarningSeconds)}
          aria-describedby="input-warning-seconds-description"
          onChange={(event) =>
            onChange({ ...value, inputWarningSeconds: event.currentTarget.value })
          }
        />
        <FieldDescription id="input-warning-seconds-description">
          {errors.inputWarningSeconds ??
            "Separate times with commas. Leave empty to turn off warnings."}
        </FieldDescription>
      </Field>
      <Field orientation="horizontal">
        <input
          id="typing-sound"
          type="checkbox"
          checked={value.typingSound}
          disabled={disabled}
          onChange={(event) => {
            setRetainPause(false);
            onChange({ ...value, typingSound: event.currentTarget.checked });
          }}
        />
        <FieldLabel htmlFor="typing-sound">Play generation sound</FieldLabel>
      </Field>
      {previewButton("generation", "generation")}
      {value.typingSound || errors.generationSoundPauseMs || retainPause ? (
        <Field data-invalid={Boolean(errors.generationSoundPauseMs)}>
          <FieldLabel htmlFor="generation-sound-pause">
            Pause between generation sounds (milliseconds)
          </FieldLabel>
          <Input
            id="generation-sound-pause"
            type="number"
            min={0}
            max={maxGenerationSoundPauseMs}
            step={1}
            value={value.generationSoundPauseMs}
            disabled={disabled}
            aria-invalid={Boolean(errors.generationSoundPauseMs)}
            aria-describedby="generation-sound-pause-description"
            onChange={(event) => {
              if (!value.typingSound) setRetainPause(true);
              onChange({ ...value, generationSoundPauseMs: event.currentTarget.value });
            }}
          />
          <FieldDescription id="generation-sound-pause-description">
            {errors.generationSoundPauseMs ??
              "Leave empty to start the sound every two seconds. A number pauses after each sound ends; zero plays continuously."}
          </FieldDescription>
        </Field>
      ) : null}
      <Field>
        <FieldLabel htmlFor="sound-order">Sound and speech order</FieldLabel>
        <NativeSelect
          id="sound-order"
          className={selectClass}
          value={value.soundOrder}
          disabled={disabled}
          onChange={(event) => {
            const soundOrder = event.currentTarget.value;
            if (soundOrder === "sound-first" || soundOrder === "simultaneous")
              onChange({ ...value, soundOrder });
          }}
        >
          <option value="sound-first">Sound first</option>
          <option value="simultaneous">Simultaneous</option>
        </NativeSelect>
      </Field>
      <Field>
        <FieldLabel htmlFor="sound-theme">Sound theme</FieldLabel>
        <NativeSelect
          id="sound-theme"
          className={selectClass}
          value={value.soundTheme}
          disabled={disabled || themes === undefined}
          aria-describedby={selectedThemeMissing ? "sound-theme-missing" : undefined}
          onChange={(event) => onChange({ ...value, soundTheme: event.currentTarget.value })}
        >
          <option value="">Built-in sounds</option>
          {selectedThemeMissing && (
            <option value={value.soundTheme}>{value.soundTheme} (not found)</option>
          )}
          {themes?.map((theme) => (
            <option key={theme} value={theme}>
              {theme}
            </option>
          ))}
        </NativeSelect>
        {selectedThemeMissing && (
          <FieldDescription id="sound-theme-missing">
            The selected theme was not found. Built-in sounds will be used.
          </FieldDescription>
        )}
      </Field>
    </FieldGroup>
  );
}
