import { useEffect, type RefObject } from "react";

export function useProviderEditorFocus(first: RefObject<HTMLInputElement | null>) {
  useEffect(() => {
    const field = first.current;
    const active = document.activeElement;
    const editor = field?.closest('[aria-label="Provider configuration editor"]');
    if (field && document.hasFocus() && (active === document.body || editor?.contains(active)))
      field.focus();
  }, [first]);
}
