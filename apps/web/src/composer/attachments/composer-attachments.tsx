import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { isRemoteMode } from "../../platform/http";
import { handleActionShortcut } from "../../action-shortcuts";
import { formatAttachmentSize } from "./attachment-size";
import type { useComposerAttachments } from "./use-composer-attachments";

export function ComposerAttachments({
  attachments,
  disabled,
  onPick,
  editor,
}: {
  attachments: ReturnType<typeof useComposerAttachments>;
  disabled: boolean;
  onPick: () => void;
  editor: RefObject<HTMLTextAreaElement | null>;
}) {
  const attachButton = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const { fileInput, finishRemotePick, busy, picking, items, error, warning, remove } = attachments;
  useEffect(() => {
    const input = fileInput.current;
    if (!input) return;
    const cancel = () => {
      restoreFocus.current = true;
      finishRemotePick([]);
    };
    input.addEventListener("cancel", cancel);
    return () => input.removeEventListener("cancel", cancel);
  }, [fileInput, finishRemotePick]);
  useLayoutEffect(() => {
    if (!restoreFocus.current || picking || busy) return;
    restoreFocus.current = false;
    const active = document.activeElement;
    if (active === document.body || active === fileInput.current) attachButton.current?.focus();
  }, [busy, picking, fileInput]);
  const counts = new Map<string, number>();
  for (const item of items) {
    const key = item.label.toLowerCase();
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const names = items.map((item) =>
    counts.get(item.label.toLowerCase()) === 1
      ? item.label
      : item.attachment.type === "file"
        ? item.attachment.path
        : item.attachment.type === "upload"
          ? `${item.label} (selected file)`
          : `${item.label} (pasted image)`,
  );
  const nameCounts = new Map<string, number>();
  const positions = new Map<string, number>();
  for (const name of names) {
    const key = name.toLowerCase();
    nameCounts.set(key, (nameCounts.get(key) ?? 0) + 1);
  }
  const displayNames = names.map((name) => {
    const key = name.toLowerCase();
    if (nameCounts.get(key) === 1) return name;
    const position = (positions.get(key) ?? 0) + 1;
    positions.set(key, position);
    return `${name} (${position})`;
  });
  return (
    <section
      aria-label="Attachments"
      data-action-shortcuts
      onKeyDown={(event) => handleActionShortcut(event.nativeEvent, event.currentTarget)}
    >
      {isRemoteMode() && (
        <Input
          ref={fileInput}
          type="file"
          multiple
          hidden
          tabIndex={-1}
          aria-hidden="true"
          onChange={(event) => {
            restoreFocus.current = true;
            finishRemotePick(Array.from(event.currentTarget.files ?? []));
          }}
        />
      )}
      <Button
        ref={attachButton}
        type="button"
        variant="secondary"
        disabled={disabled || busy}
        aria-keyshortcuts="Control+U"
        onClick={onPick}
      >
        {picking ? "Choosing files..." : "Attach files"}
      </Button>
      {busy && !picking && <p>Adding pasted attachments...</p>}
      {isRemoteMode() && items.length > 0 && (
        <p>Selected files are not restored after reloading or switching backends.</p>
      )}
      {items.length > 0 && (
        <ul aria-label="Attached files and images">
          {items.map((item, index) => (
            <li key={item.id} tabIndex={-1}>
              {displayNames[index]} ({formatAttachmentSize(item.size)}){" "}
              <Button
                type="button"
                variant="ghost"
                disabled={disabled}
                aria-label={`Remove ${displayNames[index]}`}
                onClick={(event) => {
                  const current = event.currentTarget.closest("li");
                  const neighbor = current?.nextElementSibling ?? current?.previousElementSibling;
                  if (neighbor instanceof HTMLElement) neighbor.focus();
                  else if (attachButton.current?.getAttribute("aria-disabled") !== "true")
                    attachButton.current?.focus();
                  else editor.current?.focus();
                  remove(item.id);
                }}
              >
                Remove
              </Button>
            </li>
          ))}
        </ul>
      )}
      {error && <p>Cannot attach files: {error}</p>}
      {warning && <p>{warning}</p>}
    </section>
  );
}
