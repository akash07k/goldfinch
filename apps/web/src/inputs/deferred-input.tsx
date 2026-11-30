import { useCallback, useMemo, useState, type ReactNode } from "react";
import { deferredInput, type PendingInput } from "./deferred-input-context";

export function DeferredInputProvider({ children }: { children: ReactNode }) {
  const [pending, setPending] = useState<PendingInput>();
  const register = useCallback((input: PendingInput) => {
    setPending(input);
    return () => setPending((current) => (current === input ? undefined : current));
  }, []);
  const value = useMemo(() => ({ pending, register }), [pending, register]);
  return <deferredInput.Provider value={value}>{children}</deferredInput.Provider>;
}
