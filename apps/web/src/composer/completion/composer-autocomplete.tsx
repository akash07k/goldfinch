import { Autocomplete } from "@base-ui/react/autocomplete";
import { useId, useMemo, type ChangeEvent, type ClipboardEvent, type RefObject } from "react";
import type { ComposerSendKey } from "contracts";
import { Textarea } from "@/components/ui/textarea";
import { hasVisualLine } from "./composer-caret-lines";
import { cancelIgnoredEscape, isUnhandledEscape } from "../../escape-key";
import type { useComposerCompletion } from "./use-composer-completion";

export function ComposerAutocomplete({
  editor,
  text,
  readOnly,
  sendKey,
  completion,
  onChange,
  onSelectionChange,
  onPaste,
  onSend,
}: {
  editor: RefObject<HTMLTextAreaElement | null>;
  text: string;
  readOnly: boolean;
  sendKey: ComposerSendKey;
  completion: ReturnType<typeof useComposerCompletion>;
  onChange: (event: ChangeEvent<HTMLTextAreaElement>) => void;
  onSelectionChange: () => void;
  onPaste: (event: ClipboardEvent<HTMLTextAreaElement>) => void;
  onSend: () => void;
}) {
  const id = useId();
  // Base UI's index-based IDs cannot distinguish a replacement at the same position.
  const optionIds = useMemo(() => {
    const occurrences = new Map<string, number>();
    return completion.items.map((item) => {
      const key = JSON.stringify([item.value, item.label]);
      const occurrence = occurrences.get(key) ?? 0;
      occurrences.set(key, occurrence + 1);
      const encoded = Array.from(key, (character) => character.codePointAt(0)?.toString(16)).join(
        "-",
      );
      return `${id}-${encoded}-${occurrence}`;
    });
  }, [completion.items, id]);
  return (
    <Autocomplete.Root
      value={text}
      mode="list"
      filter={null}
      open={completion.open}
      items={optionIds}
      autoHighlight="always"
      onOpenChange={(open, details) => {
        if (!open && details.reason === "escape-key" && cancelIgnoredEscape(details)) return;
        if (!open && completion.pending && details.reason === "item-press") {
          details.cancel();
          return;
        }
        if (!open) completion.dismiss();
      }}
      onItemHighlighted={(item) => {
        const index = item === undefined ? -1 : optionIds.indexOf(item);
        completion.highlight(index < 0 ? undefined : index);
      }}
      onValueChange={(value, details) => {
        if (details.reason === "item-press") completion.accept(optionIds.indexOf(value));
      }}
    >
      <Autocomplete.Input
        render={
          <Textarea
            ref={editor}
            onPaste={onPaste}
            onChange={(event) => {
              onChange(event);
              completion.refresh();
            }}
            onSelect={() => {
              onSelectionChange();
              completion.refresh();
            }}
            onFocus={completion.refresh}
            onBlur={completion.blur}
            onCompositionStart={completion.startComposition}
            onCompositionEnd={completion.endComposition}
            onKeyDownCapture={(event) => {
              if (
                completion.isComposing() ||
                event.nativeEvent.isComposing ||
                event.nativeEvent.keyCode === 229
              )
                return;
              if (event.key === "Escape" && !isUnhandledEscape(event.nativeEvent)) return;
              if (event.key === "Escape" && completion.items.length) {
                event.preventDefault();
                event.stopPropagation();
                completion.dismiss();
                return;
              }
              if (event.key === "Home" || event.key === "End" || event.key === "Escape") {
                if (event.key === "Escape") completion.dismiss();
                event.stopPropagation();
                return;
              }
              if (event.key === "ArrowUp" || event.key === "ArrowDown") {
                const node = event.currentTarget;
                if (
                  !completion.items.length ||
                  event.shiftKey ||
                  event.ctrlKey ||
                  event.altKey ||
                  event.metaKey ||
                  node.selectionStart !== node.selectionEnd ||
                  hasVisualLine(node, event.key === "ArrowUp" ? "up" : "down")
                )
                  event.stopPropagation();
              }
              if (
                (event.key === "Enter" || (event.key === "Tab" && !event.ctrlKey)) &&
                !event.shiftKey &&
                !event.altKey &&
                !event.metaKey &&
                completion.accept()
              ) {
                event.preventDefault();
                event.stopPropagation();
                return;
              }
              if (
                event.key !== "Enter" ||
                event.shiftKey ||
                event.altKey ||
                event.metaKey ||
                (sendKey === "enter" ? event.ctrlKey : !event.ctrlKey)
              )
                return;
              event.preventDefault();
              event.stopPropagation();
              if (!event.repeat) onSend();
            }}
          />
        }
        id="conversation-draft"
        readOnly={readOnly}
        aria-describedby="conversation-draft-description"
        aria-activedescendant={
          completion.highlightedIndex === undefined
            ? undefined
            : optionIds[completion.highlightedIndex]
        }
      />
      <Autocomplete.Portal>
        <Autocomplete.Positioner sideOffset={6} className="isolate z-50">
          <Autocomplete.Popup className="max-h-72 overflow-y-auto rounded-lg bg-popover p-1 text-popover-foreground shadow-md ring-1 ring-foreground/10">
            <Autocomplete.List>
              {(id: string, index: number) => (
                <Autocomplete.Item
                  key={optionIds[index]}
                  index={index}
                  value={id}
                  render={<div id={optionIds[index]} />}
                  aria-label={completion.items[index]?.accessibleLabel}
                  className="cursor-default rounded-md px-2 py-1 text-sm data-highlighted:bg-accent data-highlighted:text-accent-foreground"
                >
                  <span>{completion.items[index]?.label}</span>
                  {completion.items[index]?.description && (
                    <span> — {completion.items[index].description}</span>
                  )}
                </Autocomplete.Item>
              )}
            </Autocomplete.List>
          </Autocomplete.Popup>
        </Autocomplete.Positioner>
      </Autocomplete.Portal>
    </Autocomplete.Root>
  );
}
