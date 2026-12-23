import { useRef } from "react";
import type { ProviderDefaultsState } from "contracts";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { providerSelectClass } from "../provider-interaction";
import { isRemoteMode } from "../../../platform/http";
import { BackendProjectFolder } from "../../backend-project-folder";
import { useRetryFocus } from "../../use-retry-focus";
import { pressOnEnter } from "../../../action-shortcuts";

export type DefaultDraft = { provider: string; model: string };
export type DefaultTargetMode = "global" | "selected" | "folder";

export function ProviderDefaultsFields({
  state,
  sessionId,
  folder,
  draft,
  disabled,
  scopeDisabled,
  requested,
  desktopAvailable,
  dirty,
  needsReload,
  onMode,
  onChooseFolder,
  onDraft,
  onSave,
  onClear,
  onRevert,
  onReload,
}: {
  state: ProviderDefaultsState;
  sessionId?: string;
  folder?: string;
  draft: DefaultDraft;
  disabled: boolean;
  scopeDisabled: boolean;
  requested?: ProviderDefaultsState["target"];
  desktopAvailable: boolean;
  dirty: boolean;
  needsReload: boolean;
  onMode: (mode: DefaultTargetMode) => void;
  onChooseFolder: (backendFolder?: string) => void;
  onDraft: (draft: DefaultDraft) => void;
  onSave: () => void;
  onClear: () => void;
  onRevert: () => void;
  onReload: () => void;
}) {
  const project = state.target.project;
  const shown = requested ?? state.target;
  const mode = shown.scope === "global" ? "global" : shown.project?.kind;
  const changed = project?.kind === "selected" && project.sessionId !== sessionId;
  const saved = state.target.scope === "global" ? state.global : state.project;
  const hasSaved = saved && (saved.provider.source !== "none" || saved.model.source !== "none");
  const providers = [...new Set(state.models.map((model) => model.provider))];
  const models = state.models.filter((model) => model.provider === draft.provider);
  const keepFocus = useRetryFocus(() => document.getElementById("defaults-provider"));
  const save = useRef<HTMLButtonElement>(null);
  return (
    <>
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="defaults-scope">Default scope</FieldLabel>
          <NativeSelect
            id="defaults-scope"
            className={providerSelectClass}
            value={mode}
            disabled={scopeDisabled || dirty || needsReload}
            onChange={(event) => {
              const next = event.currentTarget.value;
              if (next === "global" || next === "selected" || next === "folder") onMode(next);
            }}
          >
            <option value="global">Global</option>
            <option value="selected" disabled={!sessionId}>
              Selected conversation project
            </option>
            <option value="folder" disabled={!folder}>
              Chosen project folder
            </option>
          </NativeSelect>
        </Field>
        {isRemoteMode() ? (
          <BackendProjectFolder
            id="defaults-backend-project-folder"
            disabled={disabled || dirty || needsReload}
            selected={folder}
            onSelect={onChooseFolder}
          />
        ) : (
          <Field>
            <Button
              type="button"
              variant="outline"
              aria-keyshortcuts="Alt+B"
              aria-describedby={desktopAvailable ? undefined : "defaults-folder-unavailable"}
              disabled={disabled || !desktopAvailable || dirty || needsReload}
              onClick={() => onChooseFolder()}
            >
              Choose project folder
            </Button>
            {!desktopAvailable && (
              <FieldDescription id="defaults-folder-unavailable">
                Project folder selection requires the desktop app.
              </FieldDescription>
            )}
            {folder && <FieldDescription>Chosen folder: {folder}</FieldDescription>}
          </Field>
        )}
        <Field>
          <FieldLabel htmlFor="defaults-provider">Default provider ID</FieldLabel>
          <Input
            id="defaults-provider"
            aria-describedby="defaults-provider-description"
            value={draft.provider}
            disabled={disabled}
            onChange={(event) => onDraft({ ...draft, provider: event.currentTarget.value })}
            onKeyDown={(event) => pressOnEnter(event, save.current)}
          />
          <FieldDescription id="defaults-provider-description">
            Type an ID or choose one from the model catalog below.
          </FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor="defaults-providers">Choose provider from catalog</FieldLabel>
          <NativeSelect
            id="defaults-providers"
            className={providerSelectClass}
            value={providers.includes(draft.provider) ? draft.provider : ""}
            disabled={disabled || providers.length === 0}
            onChange={(event) => {
              if (event.currentTarget.value)
                onDraft({ ...draft, provider: event.currentTarget.value });
            }}
          >
            <option value="">Choose a provider</option>
            {providers.map((provider) => (
              <option key={provider} value={provider}>
                {provider}
              </option>
            ))}
          </NativeSelect>
        </Field>
        <Field>
          <FieldLabel htmlFor="defaults-model">Default model ID</FieldLabel>
          <Input
            id="defaults-model"
            aria-describedby="defaults-model-description"
            value={draft.model}
            disabled={disabled}
            onChange={(event) => onDraft({ ...draft, model: event.currentTarget.value })}
            onKeyDown={(event) => pressOnEnter(event, save.current)}
          />
          <FieldDescription id="defaults-model-description">
            Both IDs are required when saving a default. Type an ID or choose one below.
          </FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor="defaults-models">Choose model from catalog</FieldLabel>
          <NativeSelect
            id="defaults-models"
            className={providerSelectClass}
            value={models.some((model) => model.id === draft.model) ? draft.model : ""}
            disabled={disabled || models.length === 0}
            onChange={(event) => {
              if (event.currentTarget.value)
                onDraft({ ...draft, model: event.currentTarget.value });
            }}
          >
            <option value="">Choose a model</option>
            {models.map((model) => (
              <option key={model.id} value={model.id}>
                {model.name === model.id ? model.id : `${model.name} (${model.id})`}
                {model.available
                  ? ""
                  : state.modelContext === "setup"
                    ? " (unavailable in setup catalog)"
                    : " (unavailable in open conversation)"}
              </option>
            ))}
          </NativeSelect>
        </Field>
      </FieldGroup>
      {changed && <p>The selected conversation changed. Reload before saving.</p>}
      {(dirty || needsReload) && <p>Save or discard this draft before changing the target.</p>}
      <div className="flex flex-wrap gap-2">
        <Button
          ref={save}
          type="button"
          aria-keyshortcuts="Alt+S"
          disabled={
            disabled ||
            needsReload ||
            changed ||
            !dirty ||
            !draft.provider.trim() ||
            !draft.model.trim()
          }
          onClick={onSave}
        >
          Save default
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={disabled || needsReload || changed || !hasSaved}
          onClick={onClear}
        >
          Clear saved default
        </Button>
        {dirty && !needsReload && (
          <Button
            type="button"
            variant="outline"
            disabled={disabled}
            onClick={(event) => {
              keepFocus(event.currentTarget);
              onRevert();
            }}
          >
            Revert draft
          </Button>
        )}
        <Button type="button" variant="outline" disabled={disabled} onClick={onReload}>
          Reload defaults
        </Button>
      </div>
    </>
  );
}
