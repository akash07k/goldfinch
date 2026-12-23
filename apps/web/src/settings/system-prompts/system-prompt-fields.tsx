import type { SystemPromptResult } from "contracts";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { providerSelectClass } from "../providers/provider-interaction";

type Selection = Pick<SystemPromptResult, "scope" | "file" | "sessionId">;

export function SystemPromptFields({
  state,
  sessionId,
  draft,
  busy,
  writing,
  requested,
  available,
  dirty,
  needsReload,
  onSelect,
  onDraft,
  onSave,
  onRemove,
  onRevert,
  onReload,
}: {
  state: SystemPromptResult;
  sessionId?: string;
  draft: string;
  busy: boolean;
  writing: boolean;
  requested?: Selection;
  available: boolean;
  dirty: boolean;
  needsReload: boolean;
  onSelect: (selection: Selection) => void;
  onDraft: (draft: string) => void;
  onSave: () => void;
  onRemove: () => void;
  onRevert: () => void;
  onReload: () => void;
}) {
  const sessionChanged = state.scope === "project" && state.sessionId !== sessionId;
  const shown = requested ?? state;
  return (
    <>
      <Field>
        <FieldLabel htmlFor="prompt-scope">Scope</FieldLabel>
        <NativeSelect
          id="prompt-scope"
          className={providerSelectClass}
          value={shown.scope}
          disabled={writing || !available || dirty || needsReload}
          onChange={(event) => {
            const scope = event.currentTarget.value;
            if (scope === "global") onSelect({ scope, file: shown.file });
            else if (scope === "project" && sessionId)
              onSelect({ scope, file: shown.file, sessionId });
          }}
        >
          <option value="global">Global</option>
          <option value="project" disabled={!sessionId}>
            Selected conversation project
          </option>
        </NativeSelect>
      </Field>
      <Field>
        <FieldLabel htmlFor="prompt-file">Prompt file</FieldLabel>
        <NativeSelect
          id="prompt-file"
          className={providerSelectClass}
          value={shown.file}
          disabled={writing || !available || dirty || needsReload || sessionChanged}
          onChange={(event) => {
            const file = event.currentTarget.value;
            if (file === "replacement" || file === "append")
              onSelect({
                scope: shown.scope,
                file,
                ...(shown.scope === "project" ? { sessionId: shown.sessionId } : {}),
              });
          }}
        >
          <option value="replacement">SYSTEM.md</option>
          <option value="append">APPEND_SYSTEM.md</option>
        </NativeSelect>
      </Field>
      <p>
        {state.path} — {state.content === null ? "Missing" : "Exists"}
        {state.linked ? " (symbolic link)" : ""}.
      </p>
      {state.scope === "project" && (
        <p>
          {sessionChanged
            ? "The selected conversation changed. This draft cannot be saved here."
            : state.activeTrusted === null
              ? "Current session trust is not available."
              : state.activeTrusted
                ? "This session trusts project resources."
                : "This session does not trust project resources; saving does not grant trust."}
        </p>
      )}
      {(dirty || needsReload) && <p>Save or discard the draft before selecting another file.</p>}
      <Field>
        <FieldLabel htmlFor="system-prompt-content">Prompt content</FieldLabel>
        <Textarea
          id="system-prompt-content"
          value={draft}
          readOnly={busy}
          rows={12}
          onChange={(event) => onDraft(event.currentTarget.value)}
        />
      </Field>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          aria-keyshortcuts="Alt+S"
          disabled={
            busy ||
            !available ||
            needsReload ||
            sessionChanged ||
            (!dirty && state.content !== null)
          }
          onClick={onSave}
        >
          Save prompt
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={busy || !available || state.content === null || sessionChanged || needsReload}
          onClick={onRemove}
        >
          Remove prompt file
        </Button>
        {dirty && !needsReload && (
          <Button type="button" variant="outline" disabled={busy} onClick={onRevert}>
            Revert draft
          </Button>
        )}
        <Button
          type="button"
          variant="outline"
          disabled={busy || !available || sessionChanged}
          onClick={onReload}
        >
          Reload file
        </Button>
      </div>
    </>
  );
}
