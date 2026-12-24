import { useId, useRef } from "react";
import { getPiSettingsField, piSettingsFields, type PiSettingsValue } from "contracts";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { pressOnEnter } from "../../action-shortcuts";
import { providerSelectClass } from "../providers/provider-interaction";
import { parsePiSetting } from "./pi-settings-draft";
import { usePiSettings } from "./use-pi-settings";
import { isRemoteMode } from "../../platform/http";
import { BackendProjectFolder } from "../backend-project-folder";
import { useRetryFocus } from "../use-retry-focus";
import { useConfirmationFocus } from "../use-confirmation-focus";

const groups = [...new Set(piSettingsFields.map((field) => field.group))];

export function PiSettingsDialog({
  sessionId,
  available,
  desktopAvailable,
}: {
  sessionId?: string;
  available: boolean;
  desktopAvailable: boolean;
}) {
  const editor = usePiSettings(sessionId, available);
  const {
    open,
    target,
    field,
    model,
    folder,
    state,
    draft,
    busy,
    reading,
    error,
    notice,
    needsReload,
    confirm,
    dirty,
    selectedChanged,
  } = editor;
  const trigger = useRef<HTMLButtonElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const load = useRef<HTMLButtonElement>(null);
  const save = useRef<HTMLButtonElement>(null);
  const questionId = useId();
  const warningId = useId();
  const keepFocus = useRetryFocus(() => document.getElementById("pi-setting-value"));
  const confirmationFocus = useConfirmationFocus(confirm, open, title);
  const definition = getPiSettingsField(field);
  const saved = state?.target.scope === "global" ? state.global : state?.project;
  const valid = parsePiSetting(field, draft) !== undefined;
  const showInvalid = !valid && (dirty || Boolean(saved?.invalid));
  const mode = target.scope === "global" ? "global" : target.project.kind;
  const disabled = busy || !available;
  const writing = busy && !reading;
  const locked = (disabled && !reading) || !available || dirty || needsReload;
  const describe = (value: PiSettingsValue | null | undefined) =>
    Array.isArray(value) ? value.join(", ") : String(value ?? "");

  return (
    <>
      <Button
        ref={trigger}
        type="button"
        variant="outline"
        disabled={!available}
        onClick={editor.openDialog}
      >
        Edit Pi settings
      </Button>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!next && !writing) {
            if (confirm) editor.setConfirm(undefined);
            else editor.close();
          }
        }}
      >
        <DialogContent
          initialFocus={title}
          finalFocus={trigger}
          showCloseButton={false}
          className="max-h-[calc(100vh-2rem)] overflow-y-auto"
          onFocusCapture={confirmationFocus.onFocusCapture}
        >
          <DialogHeader>
            <DialogTitle ref={title} tabIndex={-1}>
              Pi settings
            </DialogTitle>
            <DialogDescription>
              Edit one setting at a time. Global settings are shared with Pi and other applications;
              project resources require trust.
            </DialogDescription>
          </DialogHeader>
          {confirm && (
            <>
              <h3 id={questionId}>
                {confirm === "clear"
                  ? dirty
                    ? "Clear the saved setting and discard the draft?"
                    : `Clear the saved ${definition?.label.toLowerCase() ?? "setting"}?`
                  : "Discard the unsaved Pi settings draft?"}
              </h3>
              <p id={warningId}>Copy anything you want to keep before continuing.</p>
              <DialogFooter>
                <Button
                  ref={confirmationFocus.safe}
                  type="button"
                  aria-keyshortcuts="Alt+C"
                  aria-describedby={`${questionId} ${warningId}`}
                  onClick={() => editor.setConfirm(undefined)}
                >
                  {confirm === "clear" ? "Cancel" : "Keep editing"}
                </Button>
                <Button type="button" variant="destructive" onClick={editor.discard}>
                  {confirm === "clear" ? "Clear setting" : "Discard draft"}
                </Button>
              </DialogFooter>
            </>
          )}
          <div hidden={Boolean(confirm)} className={confirm ? "hidden" : "grid gap-4"}>
            {error && <p>{error}</p>}
            {notice && <p>{notice}</p>}
            {!available && <p>Reconnect before saving. Your draft is retained.</p>}
            {reading && !state && <p>Loading Pi setting...</p>}
            {selectedChanged && <p>The selected conversation changed. Reload before saving.</p>}
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="pi-setting-scope">Settings target</FieldLabel>
                <NativeSelect
                  id="pi-setting-scope"
                  className={providerSelectClass}
                  value={mode}
                  disabled={locked}
                  onChange={(event) => {
                    const value = event.currentTarget.value;
                    if (value === "global" || value === "selected" || value === "folder")
                      editor.selectMode(value);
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
                  id="pi-backend-project-folder"
                  disabled={locked || reading}
                  selected={folder}
                  onSelect={(path) => void editor.chooseFolder(path)}
                />
              ) : (
                <Field>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={locked || reading || !desktopAvailable}
                    onClick={() => void editor.chooseFolder()}
                    aria-keyshortcuts="Alt+B"
                    aria-describedby={desktopAvailable ? undefined : "pi-folder-unavailable"}
                  >
                    Choose project folder
                  </Button>
                  {!desktopAvailable && (
                    <FieldDescription id="pi-folder-unavailable">
                      Project folder selection requires the desktop app.
                    </FieldDescription>
                  )}
                  {folder && <FieldDescription>Chosen folder: {folder}</FieldDescription>}
                </Field>
              )}
              <Field>
                <FieldLabel htmlFor="pi-setting-field">Pi setting</FieldLabel>
                <NativeSelect
                  id="pi-setting-field"
                  className={providerSelectClass}
                  value={field}
                  disabled={locked}
                  onChange={(event) => {
                    const next = event.currentTarget.value;
                    const matched = piSettingsFields.find((item) => item.id === next);
                    if (matched) editor.selectField(matched.id);
                  }}
                >
                  {groups.map((group) => (
                    <optgroup key={group} label={group}>
                      {piSettingsFields
                        .filter((item) => item.group === group)
                        .map((item) => (
                          <option key={item.id} value={item.id}>
                            {item.label}
                          </option>
                        ))}
                    </optgroup>
                  ))}
                </NativeSelect>
              </Field>
              {definition?.model && (
                <Field>
                  <FieldLabel htmlFor="pi-setting-model">Model key</FieldLabel>
                  <Input
                    id="pi-setting-model"
                    value={model}
                    disabled={locked}
                    aria-describedby="pi-setting-model-help"
                    onChange={(event) => editor.setModel(event.currentTarget.value)}
                    onKeyDown={(event) => pressOnEnter(event, load.current)}
                  />
                  <FieldDescription id="pi-setting-model-help">
                    Enter the exact provider/model ID, then load its setting.
                  </FieldDescription>
                  <Button
                    ref={load}
                    type="button"
                    variant="outline"
                    disabled={locked || !/^[^/]+\/.+$/u.test(model)}
                    onClick={editor.loadModel}
                  >
                    Load model setting
                  </Button>
                </Field>
              )}
              {state && definition && (
                <Field data-invalid={showInvalid || undefined}>
                  <FieldLabel htmlFor="pi-setting-value">{definition.label}</FieldLabel>
                  {definition.kind === "boolean" || definition.kind === "choice" ? (
                    <NativeSelect
                      id="pi-setting-value"
                      className={providerSelectClass}
                      value={draft}
                      disabled={disabled}
                      aria-invalid={showInvalid || undefined}
                      aria-describedby="pi-setting-help"
                      onChange={(event) => editor.setDraft(event.currentTarget.value)}
                    >
                      <option value="">Choose a value</option>
                      {(definition.kind === "boolean"
                        ? ["true", "false"]
                        : (definition.choices ?? [])
                      ).map((value) => (
                        <option key={value} value={value}>
                          {value === "true" ? "On" : value === "false" ? "Off" : value}
                        </option>
                      ))}
                    </NativeSelect>
                  ) : definition.kind === "lines" ? (
                    <Textarea
                      id="pi-setting-value"
                      value={draft}
                      disabled={disabled}
                      aria-invalid={showInvalid || undefined}
                      aria-describedby="pi-setting-help"
                      onChange={(event) => editor.setDraft(event.currentTarget.value)}
                    />
                  ) : (
                    <Input
                      id="pi-setting-value"
                      value={draft}
                      disabled={disabled}
                      aria-invalid={showInvalid || undefined}
                      aria-describedby="pi-setting-help"
                      onChange={(event) => editor.setDraft(event.currentTarget.value)}
                      onKeyDown={(event) => pressOnEnter(event, save.current)}
                    />
                  )}
                  <FieldDescription id="pi-setting-help">
                    {definition.description}{" "}
                    {definition.kind === "lines"
                      ? "Enter one item per line; an empty list is explicit."
                      : ""}
                    {definition.kind === "integer"
                      ? field.startsWith("compaction.")
                        ? " Enter a nonnegative whole number."
                        : field === "codemode.inlineBudget"
                          ? " Enter a nonnegative number."
                          : " Enter a number."
                      : ""}
                    {definition.kind === "timeout"
                      ? ' Enter a nonnegative number or "disabled".'
                      : ""}
                    {field === "extensions" || field === "skills" || field === "prompts"
                      ? " Global paths are relative to the Pi agent directory; project paths are relative to the project's .pi directory."
                      : ""}
                  </FieldDescription>
                </Field>
              )}
            </FieldGroup>
            {definition?.globalOnly && target.scope !== "global" && (
              <p>This setting can only be saved globally.</p>
            )}
            {state && (
              <>
                <p>Global file: {state.globalPath}</p>
                {state.projectPath && <p>Project file: {state.projectPath}</p>}
                {state.projectCwd && (
                  <p>
                    Saved project trust:{" "}
                    {state.projectTrust === null
                      ? "undecided"
                      : state.projectTrust
                        ? "trusted"
                        : "not trusted"}
                    . Session-only trust may differ.
                  </p>
                )}
                <p>
                  Saved in target:{" "}
                  {saved?.invalid
                    ? "Not recognized by this editor"
                    : saved?.present
                      ? describe(saved.value) || "(empty)"
                      : "Not set"}
                </p>
                <p>
                  Effective:{" "}
                  {state.effective
                    ? `${state.effective.value === null ? "Determined by Pi" : describe(state.effective.value) || "(empty)"} (${state.effective.source})`
                    : "Unavailable until trust or invalid settings are resolved"}
                  .
                </p>
                {state.effective?.explanation && <p>{state.effective.explanation}</p>}
              </>
            )}
            {(dirty || needsReload) && (
              <p>Save or discard this draft before changing the setting or target.</p>
            )}
            <div className="flex flex-wrap gap-2">
              <Button
                ref={save}
                type="button"
                aria-keyshortcuts="Alt+S"
                disabled={
                  disabled ||
                  !state ||
                  !valid ||
                  needsReload ||
                  selectedChanged ||
                  Boolean(definition?.globalOnly && target.scope !== "global")
                }
                onClick={editor.save}
              >
                Save setting
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={
                  disabled ||
                  !state ||
                  !saved?.present ||
                  needsReload ||
                  selectedChanged ||
                  Boolean(definition?.globalOnly && target.scope !== "global")
                }
                onClick={editor.clear}
              >
                Clear saved setting
              </Button>
              {dirty && !needsReload && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={disabled}
                  onClick={(event) => {
                    keepFocus(event.currentTarget);
                    editor.revert();
                  }}
                >
                  Revert draft
                </Button>
              )}
              <Button
                type="button"
                variant="outline"
                disabled={disabled || Boolean(definition?.model && !/^[^/]+\/.+$/u.test(model))}
                onClick={editor.reload}
              >
                Reload setting
              </Button>
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" disabled={writing} onClick={editor.close}>
                Close Pi settings
              </Button>
            </DialogFooter>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
