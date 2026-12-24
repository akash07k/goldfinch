export type LocalDraftStatus = { status: "saved" } | { status: "failed"; message: string };
export type DraftWriter = {
  update: (draft: string) => void;
  /** True when a failed save succeeded this time. */
  retry: () => boolean;
  flush: () => Promise<void>;
  isPaused: () => boolean;
  forgetSaved: () => void;
};

export function createLocalDraftWriter(
  initialDraft: string,
  save: (draft: string) => void,
  report: (status: LocalDraftStatus) => void,
  initiallyBlocked = false,
): DraftWriter & { setBlocked: (blocked: boolean) => void } {
  let desired = initialDraft;
  let failure: string | undefined;
  let blocked = initiallyBlocked;

  function write(retried = false) {
    try {
      save(desired);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // Typing while saves keep failing must not repeat the warning.
      if (retried || message !== failure) report({ status: "failed", message });
      failure = message;
      return;
    }
    failure = undefined;
    report({ status: "saved" });
  }

  return {
    update(draft: string) {
      if (blocked) throw new Error("Cannot load this draft. Retry local draft storage.");
      desired = draft;
      write();
    },
    retry() {
      if (failure === undefined) return false;
      write(true);
      return failure === undefined;
    },
    isPaused: () => blocked,
    forgetSaved() {
      desired = "";
      failure = undefined;
    },
    setBlocked(value: boolean) {
      blocked = value;
    },
    async flush() {
      if (blocked) throw new Error("Cannot load this draft. Retry local draft storage.");
      if (failure !== undefined) throw new Error(failure);
    },
  };
}
