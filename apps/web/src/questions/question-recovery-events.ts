const listeners = new Set<() => void>();

export function publishQuestionRecoveryChange() {
  for (const listener of listeners) listener();
}

export function subscribeQuestionRecoveryChanges(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
