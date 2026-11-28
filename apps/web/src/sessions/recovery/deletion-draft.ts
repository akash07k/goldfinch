import { sessionPathKey } from "../session-path";

export type DeletionDraftSnapshot = { text: string; attachments: string[] };
type DeletionDraft = {
  pause: () => () => void;
  settle: () => Promise<DeletionDraftSnapshot>;
  discardSaved?: () => void;
};

export class DeletionDraftSaveFailure extends Error {
  constructor(error: unknown) {
    super(error instanceof Error ? error.message : String(error), { cause: error });
  }
}

export async function flushDeletionDraft(flush: () => Promise<void>) {
  try {
    await flush();
  } catch (error) {
    throw new DeletionDraftSaveFailure(error);
  }
}

const drafts = new Map<string, DeletionDraft>();
const paused = new Set<string>();

export function registerDeletionDraft(sessionFile: string, draft: DeletionDraft) {
  const key = sessionPathKey(sessionFile);
  if (drafts.has(key)) throw new Error("The session draft is already registered.");
  drafts.set(key, draft);
  return () => {
    if (drafts.get(key) === draft) drafts.delete(key);
  };
}

export function pauseDeletionDraft(sessionFile: string) {
  const key = sessionPathKey(sessionFile);
  if (paused.has(key)) throw new Error("Session draft deletion is already in progress.");
  paused.add(key);
  const draft = drafts.get(key);
  let releaseDraft: (() => void) | undefined;
  try {
    releaseDraft = draft?.pause();
  } catch (error) {
    paused.delete(key);
    throw error;
  }
  let released = false;
  let settled = false;
  return {
    settle: async () => {
      const result = await draft?.settle();
      if (released || drafts.get(key) !== draft)
        throw new Error("The draft editor changed. Refresh before deleting it.");
      settled = true;
      return result;
    },
    discardSaved(removeStored: () => void) {
      if (!settled || released || drafts.get(key) !== draft)
        throw new Error("The draft editor changed. Refresh before deleting it.");
      if (draft && !draft.discardSaved)
        throw new Error("The draft editor cannot be safely cleared.");
      removeStored();
      draft?.discardSaved?.();
    },
    release() {
      if (released) return;
      released = true;
      paused.delete(key);
      releaseDraft?.();
    },
  };
}

export function isDeletionDraftPaused(sessionFile: string) {
  return paused.has(sessionPathKey(sessionFile));
}
