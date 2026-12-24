import { useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { announceForeground } from "../../feedback/foreground-announcement";
import { toastForeground } from "../../feedback/foreground-toast";
import { chooseSessionStorageFolder } from "../../platform/platform";
import { isRemoteMode } from "../../platform/http";
import { sessionPathKey } from "../../sessions/session-path";

export function SessionStorageEditor({
  value,
  onChange,
  disabled,
  error,
  onPickingChange,
}: {
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
  error?: string;
  onPickingChange?: (picking: boolean) => void;
}) {
  const [picking, setPicking] = useState(false);
  const [pickerError, setPickerError] = useState("");
  const addButton = useRef<HTMLButtonElement>(null);
  const folderList = useRef<HTMLUListElement>(null);
  const removedIndex = useRef<number | null>(null);
  const folders = value.split(/\r?\n/).filter((root) => root.length > 0);
  const remote = isRemoteMode();

  useLayoutEffect(() => {
    if (removedIndex.current === null) return;
    const buttons = folderList.current?.querySelectorAll<HTMLButtonElement>("button");
    const index = Math.min(removedIndex.current, (buttons?.length ?? 0) - 1);
    if (index >= 0) buttons?.[index]?.focus();
    else addButton.current?.focus();
    removedIndex.current = null;
  }, [value]);

  async function addFolder() {
    if (disabled || picking) return;
    setPicking(true);
    onPickingChange?.(true);
    setPickerError("");
    try {
      const selected = await chooseSessionStorageFolder();
      if (!selected) return;
      if (folders.some((folder) => sessionPathKey(folder) === sessionPathKey(selected))) {
        const message = "This folder is already listed.";
        setPickerError(message);
        toastForeground(`Cannot add session storage folder: ${message}`, "error");
        return;
      }
      onChange([...folders, selected].join("\n"));
      announceForeground(
        "Session storage folder added to the draft. Save session storage to keep it.",
      );
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : typeof error === "string"
            ? error
            : "Picker failed.";
      setPickerError(message);
      toastForeground(`Cannot add session storage folder: ${message}`, "error");
    } finally {
      setPicking(false);
      onPickingChange?.(false);
    }
  }

  return (
    <FieldGroup>
      <Field>
        <FieldLabel htmlFor="session-roots">Additional session storage folders</FieldLabel>
        <Textarea
          id="session-roots"
          value={value}
          disabled={disabled || picking}
          aria-invalid={Boolean(error)}
          aria-describedby={
            error ? "session-roots-description session-roots-error" : "session-roots-description"
          }
          onChange={(event) => {
            onChange(event.currentTarget.value);
            setPickerError("");
          }}
        />
        <FieldDescription id="session-roots-description">
          Enter one absolute {remote ? "backend " : ""}folder path per line. Global and
          environment-selected folders, and project settings for known working directories, are
          checked automatically. Historical --session-dir folders must be added here if they are not
          otherwise known. Removing a folder from this list does not delete its sessions.
        </FieldDescription>
        {error && <p id="session-roots-error">{error}</p>}
      </Field>
      <Button
        ref={addButton}
        type="button"
        variant="outline"
        disabled={disabled || remote || picking}
        onClick={() => void addFolder()}
      >
        Add session storage folder
      </Button>
      {remote && <FieldDescription>Enter backend folders in the list above.</FieldDescription>}
      {pickerError && <p>Cannot add session storage folder: {pickerError}</p>}
      {folders.length > 0 && (
        <ul ref={folderList} aria-label="Additional session storage folders">
          {folders.map((folder, index) => (
            <li key={`${folder}:${index}`}>
              {folder}
              <Button
                type="button"
                variant="outline"
                disabled={disabled || picking}
                aria-label={`Remove ${folder}`}
                onClick={() => {
                  removedIndex.current = index;
                  onChange(folders.filter((_, position) => position !== index).join("\n"));
                  setPickerError("");
                  announceForeground(
                    "Session storage folder removed from the draft. Save session storage to keep the change.",
                  );
                }}
              >
                Remove
              </Button>
            </li>
          ))}
        </ul>
      )}
    </FieldGroup>
  );
}
