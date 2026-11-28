let recovery: ((text: string) => boolean) | undefined;

export function registerCopyRecovery(show: (text: string) => boolean) {
  if (recovery) throw new Error("Copy recovery is already registered.");
  recovery = show;
  return () => {
    if (recovery === show) recovery = undefined;
  };
}

function copyWithSelection(text: string) {
  if (typeof document.execCommand !== "function") return false;
  const active = document.activeElement;
  const input =
    active instanceof HTMLTextAreaElement || active instanceof HTMLInputElement
      ? active
      : undefined;
  const start = input?.selectionStart;
  const end = input?.selectionEnd;
  const direction = input?.selectionDirection;
  const selection = document.getSelection();
  const ranges = selection
    ? Array.from({ length: selection.rangeCount }, (_, index) =>
        selection.getRangeAt(index).cloneRange(),
      )
    : [];
  const temporary = document.createElement("textarea");
  temporary.value = text;
  temporary.readOnly = true;
  temporary.tabIndex = -1;
  temporary.style.position = "fixed";
  temporary.style.left = "-9999px";
  const host =
    active instanceof Element
      ? (active.closest('[role="dialog"], [role="alertdialog"], dialog[open]') ?? document.body)
      : document.body;
  host.append(temporary);
  try {
    temporary.focus({ preventScroll: true });
    temporary.select();
    if (
      document.activeElement !== temporary ||
      temporary.selectionStart !== 0 ||
      temporary.selectionEnd !== text.length
    )
      return false;
    return document.execCommand("copy");
  } finally {
    temporary.remove();
    if (active instanceof HTMLElement && active.isConnected) active.focus({ preventScroll: true });
    if (input && start != null && end != null)
      input.setSelectionRange(start, end, direction ?? undefined);
    if (selection && ranges.length) {
      selection.removeAllRanges();
      for (const range of ranges) selection.addRange(range);
    }
  }
}

export async function writeClipboardText(text: string): Promise<boolean> {
  let failure: unknown;
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (error) {
      failure = error;
    }
  } else {
    try {
      if (copyWithSelection(text)) return true;
    } catch (error) {
      failure = error;
    }
  }
  if (recovery?.(text)) return false;
  if (failure instanceof Error) throw failure;
  throw new Error("Clipboard unavailable. Select and copy the text manually.");
}
