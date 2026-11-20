import { AsyncLocalStorage } from "node:async_hooks";

type Origin = { owner: string | null; active: boolean };
const origins = new AsyncLocalStorage<Origin>();

export function withEditorOrigin<T>(owner: string | null, operation: (finish: () => void) => T): T {
  const origin = { owner, active: true };
  return origins.run(origin, () => operation(() => (origin.active = false)));
}

export function currentEditorOrigin() {
  const origin = origins.getStore();
  return origin?.active ? origin.owner : undefined;
}
