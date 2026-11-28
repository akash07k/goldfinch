import { useLayoutEffect, useRef } from "react";

export function useProviderEditorDirty(
  values: unknown[],
  onDirtyChange?: (dirty: boolean) => void,
) {
  const snapshot = JSON.stringify(values);
  const initial = useRef(snapshot);
  useLayoutEffect(() => {
    onDirtyChange?.(snapshot !== initial.current);
  }, [snapshot, onDirtyChange]);
}
