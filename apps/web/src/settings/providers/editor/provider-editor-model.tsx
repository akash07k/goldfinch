import { useLayoutEffect, useRef, useState } from "react";
import type { ProviderEditorAction } from "contracts";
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
import { Textarea } from "@/components/ui/textarea";
import { announceForeground } from "../../../feedback/foreground-announcement";
import { toastForeground } from "../../../feedback/foreground-toast";
import { useProviderEditorDirty } from "./provider-editor-dirty";
import { useProviderEditorFocus } from "./provider-editor-focus";
import { providerSelectClass } from "../provider-interaction";
import { optionalPositiveInteger, parseJsonObject, record } from "./provider-editor-values";

type SaveModel = Extract<ProviderEditorAction, { type: "save-model" }>;
type Fields = SaveModel["fields"];
const common: readonly string[] = ["temperature", "top_p", "top_k"];

function text(value: unknown): string {
  return value === undefined ? "" : typeof value === "string" ? value : JSON.stringify(value);
}

export function ProviderEditorModel({
  revision,
  provider,
  initialId,
  initialName,
  target,
  definition,
  knownModels,
  busy,
  saving,
  save,
  cancel,
  onDirtyChange,
}: {
  revision: string;
  provider: string;
  initialId: string;
  initialName?: string;
  target: "custom" | "override";
  definition?: Record<string, unknown>;
  knownModels: string[];
  busy: boolean;
  saving: boolean;
  save: (action: SaveModel) => Promise<boolean>;
  cancel: () => void;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const sampling = record(definition?.samplingParams);
  const invalidSampling = definition?.samplingParams !== undefined && !sampling;
  const otherSampling = Object.fromEntries(
    Object.entries(sampling ?? {}).filter(([key]) => !common.includes(key)),
  );
  const [id, setId] = useState(initialId);
  const [name, setName] = useState(initialName ?? text(definition?.name));
  const [context, setContext] = useState(text(definition?.contextWindow));
  const [maxTokens, setMaxTokens] = useState(text(definition?.maxTokens));
  const initialReasoning =
    definition?.reasoning === true ? "yes" : definition?.reasoning === false ? "no" : "default";
  const [reasoning, setReasoning] = useState(initialReasoning);
  const [overrideInput, setOverrideInput] = useState(
    target !== "override" || definition?.input !== undefined,
  );
  const [textInput, setTextInput] = useState(
    Array.isArray(definition?.input) ? definition.input.includes("text") : target !== "override",
  );
  const [imageInput, setImageInput] = useState(
    Array.isArray(definition?.input) && definition.input.includes("image"),
  );
  const [inputChanged, setInputChanged] = useState(false);
  const [temperature, setTemperature] = useState(text(sampling?.temperature));
  const [topP, setTopP] = useState(text(sampling?.top_p));
  const [topK, setTopK] = useState(text(sampling?.top_k));
  const [additional, setAdditional] = useState(JSON.stringify(otherSampling, null, 2));
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState<{ message: string; field?: string }>();
  const first = useRef<HTMLInputElement>(null);
  const saveButton = useRef<HTMLButtonElement>(null);
  const collision = target === "custom" && !definition && knownModels.includes(id);
  const fixedId = Boolean(definition) || target === "override";
  useProviderEditorDirty(
    [
      id,
      name,
      context,
      maxTokens,
      reasoning,
      overrideInput,
      textInput,
      imageInput,
      temperature,
      topP,
      topK,
      additional,
    ],
    onDirtyChange,
  );

  useProviderEditorFocus(first);
  useLayoutEffect(() => {
    if (error?.field) document.getElementById(error.field)?.focus();
  }, [error]);

  function invalid(field: string, description?: string) {
    const failed = error?.field === field;
    return {
      "aria-invalid": failed || undefined,
      "aria-describedby":
        [description, failed && "model-editor-error"].filter(Boolean).join(" ") || undefined,
    };
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    let field: string | undefined = fixedId ? undefined : "model-editor-id";
    try {
      if (!id.trim() || id.trim() !== id)
        throw new Error("Enter a model ID without surrounding spaces.");
      field = "model-editor-confirm";
      if (collision && !confirmed) throw new Error("Confirm the shared model identity.");
      field = undefined;
      if (invalidSampling)
        throw new Error(
          "Existing sampling parameters must be an object. Fix them in models.json first.",
        );
      const fields: Fields = {};
      if (name !== text(definition?.name)) fields.name = name || null;
      field = "model-editor-context";
      if (context !== text(definition?.contextWindow))
        fields.contextWindow = optionalPositiveInteger(context, "Context window");
      field = "model-editor-max";
      if (maxTokens !== text(definition?.maxTokens))
        fields.maxTokens = optionalPositiveInteger(maxTokens, "Maximum output tokens");
      if (reasoning !== initialReasoning)
        fields.reasoning = reasoning === "default" ? null : reasoning === "yes";
      if (inputChanged) {
        if (target === "override" && !overrideInput) {
          if (definition?.input !== undefined) fields.input = null;
        } else {
          field = "model-editor-text";
          const input: ("text" | "image")[] = [];
          if (textInput) input.push("text");
          if (imageInput) input.push("image");
          if (!input.length) throw new Error("Select at least one input capability.");
          fields.input = input;
        }
      }
      const samplingChanges: SaveModel["sampling"] = { set: {}, remove: [] };
      for (const [key, value] of [
        ["temperature", temperature],
        ["top_p", topP],
        ["top_k", topK],
      ] as const) {
        field = `model-${key.replace("_", "-")}`;
        if (value === text(sampling?.[key])) continue;
        if (!value.trim()) {
          if (sampling && Object.hasOwn(sampling, key)) samplingChanges.remove.push(key);
        } else {
          const parsed = Number(value);
          if (!Number.isFinite(parsed) || (key === "top_k" && !Number.isInteger(parsed)))
            throw new Error(`${key} must be ${key === "top_k" ? "a whole number" : "a number"}.`);
          samplingChanges.set = { ...samplingChanges.set, [key]: parsed };
        }
      }
      field = "model-extra-sampling";
      const extra = parseJsonObject(additional);
      if (Object.keys(extra).some((key) => common.includes(key)))
        throw new Error("Use the dedicated fields for temperature, top_p, and top_k.");
      for (const key of Object.keys(otherSampling))
        if (!Object.hasOwn(extra, key)) samplingChanges.remove.push(key);
      for (const [key, value] of Object.entries(extra)) {
        if (
          !Object.hasOwn(otherSampling, key) ||
          JSON.stringify(value) !== JSON.stringify(otherSampling[key])
        )
          samplingChanges.set = { ...samplingChanges.set, [key]: value };
      }
      field = undefined;
      setError(undefined);
      if (document.hasFocus() && event.currentTarget.contains(document.activeElement))
        saveButton.current?.focus();
      await save({
        type: "save-model",
        revision,
        provider,
        model: id,
        target,
        create: !definition,
        collisionConfirmed: confirmed,
        fields,
        sampling: samplingChanges,
      });
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : "Cannot validate the model.";
      setError({ message, field });
      if (!field) toastForeground(message, "error");
      // Focusing the already focused field would not read its new error.
      else if (document.activeElement?.id === field) announceForeground(message);
    }
  }

  return (
    <form
      onSubmit={(event) => void submit(event)}
      onChangeCapture={(event) => {
        if (
          event.target instanceof HTMLElement &&
          (event.target.id === error?.field ||
            (error?.field === "model-editor-text" &&
              ["model-editor-image", "model-editor-override-input"].includes(event.target.id)))
        )
          setError(undefined);
      }}
    >
      <FieldGroup>
        <h3>
          {target === "override"
            ? "Managed model override"
            : definition
              ? "Edit model"
              : "Add model"}
        </h3>
        <Field>
          <FieldLabel htmlFor="model-editor-id">Model ID</FieldLabel>
          <Input
            ref={fixedId ? undefined : first}
            id="model-editor-id"
            {...invalid("model-editor-id", "model-editor-id-description")}
            value={id}
            readOnly={fixedId}
            disabled={saving}
            onChange={(event) => {
              setId(event.currentTarget.value);
              setConfirmed(false);
            }}
          />
          <FieldDescription id="model-editor-id-description">
            Saved IDs cannot be renamed.
          </FieldDescription>
        </Field>
        {collision && (
          <Field orientation="horizontal">
            <input
              id="model-editor-confirm"
              {...invalid("model-editor-confirm")}
              type="checkbox"
              checked={confirmed}
              disabled={saving}
              onChange={(event) => setConfirmed(event.currentTarget.checked)}
            />
            <FieldLabel htmlFor="model-editor-confirm">
              I understand this ID shares an existing model identity.
            </FieldLabel>
          </Field>
        )}
        <Field>
          <FieldLabel htmlFor="model-editor-name">Display name</FieldLabel>
          <Input
            ref={fixedId ? first : undefined}
            id="model-editor-name"
            value={name}
            disabled={saving}
            onChange={(event) => setName(event.currentTarget.value)}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="model-editor-context">Context window</FieldLabel>
          <Input
            id="model-editor-context"
            {...invalid("model-editor-context", "model-editor-context-description")}
            inputMode="numeric"
            value={context}
            disabled={saving}
            onChange={(event) => setContext(event.currentTarget.value)}
          />
          <FieldDescription id="model-editor-context-description">
            This is Pi model metadata; it does not change the server's configured capacity.
          </FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor="model-editor-max">Maximum output tokens</FieldLabel>
          <Input
            id="model-editor-max"
            {...invalid("model-editor-max")}
            inputMode="numeric"
            value={maxTokens}
            disabled={saving}
            onChange={(event) => setMaxTokens(event.currentTarget.value)}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="model-editor-reasoning">Supports reasoning</FieldLabel>
          <NativeSelect
            id="model-editor-reasoning"
            className={providerSelectClass}
            value={reasoning}
            disabled={saving}
            onChange={(event) => setReasoning(event.currentTarget.value)}
          >
            <option value="default">Use Pi's default</option>
            <option value="yes">Yes</option>
            <option value="no">No</option>
          </NativeSelect>
        </Field>
        <FieldSet aria-describedby={target === "override" ? "model-input-description" : undefined}>
          <FieldLegend>Input capabilities</FieldLegend>
          {target === "override" && (
            <>
              <FieldDescription id="model-input-description">
                Unless overridden, input capabilities are inherited from Pi's managed model.
              </FieldDescription>
              <Field orientation="horizontal">
                <input
                  id="model-editor-override-input"
                  type="checkbox"
                  checked={overrideInput}
                  disabled={saving}
                  onChange={(event) => {
                    setOverrideInput(event.currentTarget.checked);
                    setInputChanged(true);
                  }}
                />
                <FieldLabel htmlFor="model-editor-override-input">
                  Override input capabilities
                </FieldLabel>
              </Field>
            </>
          )}
          {overrideInput && (
            <>
              <Field orientation="horizontal">
                <input
                  id="model-editor-text"
                  {...invalid("model-editor-text")}
                  type="checkbox"
                  checked={textInput}
                  disabled={saving}
                  onChange={(event) => {
                    setTextInput(event.currentTarget.checked);
                    setInputChanged(true);
                  }}
                />
                <FieldLabel htmlFor="model-editor-text">Text</FieldLabel>
              </Field>
              <Field orientation="horizontal">
                <input
                  id="model-editor-image"
                  type="checkbox"
                  checked={imageInput}
                  disabled={saving}
                  onChange={(event) => {
                    setImageInput(event.currentTarget.checked);
                    setInputChanged(true);
                  }}
                />
                <FieldLabel htmlFor="model-editor-image">Images</FieldLabel>
              </Field>
            </>
          )}
        </FieldSet>
        <FieldSet aria-describedby="model-sampling-description">
          <FieldLegend>Sampling defaults</FieldLegend>
          <FieldDescription id="model-sampling-description">
            Pi applies sampling defaults only to supported OpenAI-compatible APIs. Endpoints may
            reject or ignore them; thinking-level and request values can override them.
          </FieldDescription>
          <Field>
            <FieldLabel htmlFor="model-temperature">Temperature</FieldLabel>
            <Input
              id="model-temperature"
              {...invalid("model-temperature")}
              value={temperature}
              disabled={saving}
              onChange={(event) => setTemperature(event.currentTarget.value)}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="model-top-p">top_p</FieldLabel>
            <Input
              id="model-top-p"
              {...invalid("model-top-p")}
              value={topP}
              disabled={saving}
              onChange={(event) => setTopP(event.currentTarget.value)}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="model-top-k">top_k</FieldLabel>
            <Input
              id="model-top-k"
              {...invalid("model-top-k")}
              value={topK}
              disabled={saving}
              onChange={(event) => setTopK(event.currentTarget.value)}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="model-extra-sampling">Additional parameters as JSON</FieldLabel>
            <Textarea
              id="model-extra-sampling"
              value={additional}
              disabled={saving}
              aria-invalid={error?.field === "model-extra-sampling" || undefined}
              aria-describedby={
                error?.field === "model-extra-sampling"
                  ? "model-extra-sampling-warning model-editor-error"
                  : "model-extra-sampling-warning"
              }
              onChange={(event) => setAdditional(event.currentTarget.value)}
            />
            <FieldDescription id="model-extra-sampling-warning">
              Additional names can overwrite request fields including model, messages, and tools.
            </FieldDescription>
          </Field>
        </FieldSet>
        {error && <p id="model-editor-error">{error.message}</p>}
        <div className="flex flex-wrap gap-2">
          <Button ref={saveButton} type="submit" aria-keyshortcuts="Alt+S" disabled={busy}>
            Save model
          </Button>
          <Button
            type="button"
            variant="outline"
            aria-keyshortcuts="Alt+C"
            disabled={busy}
            onClick={cancel}
          >
            Cancel
          </Button>
        </div>
      </FieldGroup>
    </form>
  );
}
