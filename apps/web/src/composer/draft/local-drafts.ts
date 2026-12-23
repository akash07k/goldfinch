import { validateConversationSelection, type ConversationSelection } from "contracts";
import { sessionPathKey } from "../../sessions/session-path";

const prefix = "goldfinch:draft:";
const selectionPrefix = "goldfinch:selection:";

export type StoredDraft = { frontendId: string; selection: ConversationSelection };
/** Gets the one draft a save changed, or nothing when the list needs to be read again. */
type DraftListener = (saved?: StoredDraft) => void;

function draftKey(backend: string, frontendId: string, sessionFile: string) {
  return prefix + JSON.stringify([backend, frontendId, sessionPathKey(sessionFile)]);
}

function keyParts(key: string) {
  const value: unknown = JSON.parse(key.slice(prefix.length));
  if (!Array.isArray(value) || value.length !== 3)
    throw new Error("A local draft has an invalid key.");
  const [backend, frontendId, sessionFile]: unknown[] = value;
  if (
    typeof backend !== "string" ||
    !backend ||
    typeof frontendId !== "string" ||
    !frontendId ||
    typeof sessionFile !== "string" ||
    !sessionFile
  )
    throw new Error("A local draft has an invalid key.");
  return [backend, frontendId, sessionFile] as const;
}

function read(storage: Storage, key: string, anyPathStyle = false) {
  const value = storage.getItem(key);
  if (value === null) return null;
  const selection = validateConversationSelection(JSON.parse(value) as unknown);
  const [, , path] = keyParts(key);
  if (
    sessionPathKey(selection.sessionFile) !== path &&
    (!anyPathStyle ||
      (sessionPathKey(selection.sessionFile, "windows") !== path &&
        sessionPathKey(selection.sessionFile, "posix") !== path))
  )
    throw new Error("A local draft does not match its stored session.");
  return selection;
}

export function createLocalDrafts(storage: Storage, backend: string, frontendId: string) {
  if (!backend || !frontendId) throw new Error("A backend and frontend identity are required.");
  const selectionKey = selectionPrefix + JSON.stringify([backend, frontendId]);
  const listeners = new Set<DraftListener>();
  const revisions = new Map<string, number>();

  function loadSelection() {
    const value = storage.getItem(selectionKey);
    if (value === null) return null;
    return validateConversationSelection(JSON.parse(value) as unknown);
  }

  function saveSelection(selection: ConversationSelection | null) {
    if (!selection) {
      storage.removeItem(selectionKey);
      return;
    }
    storage.setItem(
      selectionKey,
      JSON.stringify(validateConversationSelection({ ...selection, draft: "" })),
    );
  }

  function load(sessionFile: string) {
    return read(storage, draftKey(backend, frontendId, sessionFile));
  }

  function save(selection: ConversationSelection) {
    validateConversationSelection(selection);
    const key = draftKey(backend, frontendId, selection.sessionFile);
    revisions.set(key, (revisions.get(key) ?? 0) + 1);
    storage.setItem(key, JSON.stringify(selection));
    listeners.forEach((listener) => listener({ frontendId, selection }));
  }

  function captureOwn(owner: string, selection: ConversationSelection) {
    if (owner !== frontendId)
      throw new Error("Cannot establish the draft owner's status. If it is open, delete it there.");
    const key = draftKey(backend, frontendId, selection.sessionFile);
    const current = read(storage, key);
    if (!current || JSON.stringify(current) !== JSON.stringify(selection))
      throw new Error("The saved draft changed. Refresh before deleting it.");
    return { key, selection: current, revision: revisions.get(key) ?? 0 };
  }

  function removeCaptured(captured: ReturnType<typeof captureOwn>) {
    if (captured.key !== draftKey(backend, frontendId, captured.selection.sessionFile))
      throw new Error("Cannot establish the draft owner's status.");
    const current = read(storage, captured.key);
    if (
      (revisions.get(captured.key) ?? 0) !== captured.revision ||
      !current ||
      JSON.stringify(current) !== JSON.stringify(captured.selection)
    )
      throw new Error("The saved draft changed. Refresh before deleting it.");
    storage.removeItem(captured.key);
    revisions.set(captured.key, captured.revision + 1);
    listeners.forEach((listener) => listener());
  }

  function saveNew(selection: ConversationSelection) {
    if (load(selection.sessionFile)?.draft)
      throw new Error("This frontend already has a draft for that conversation.");
    save(selection);
  }

  function matching(include: (storedBackend: string, owner: string) => boolean): StoredDraft[] {
    const drafts: StoredDraft[] = [];
    for (let index = 0; index < storage.length; index++) {
      const key = storage.key(index);
      if (!key?.startsWith(prefix)) continue;
      const [storedBackend, owner] = keyParts(key);
      if (!include(storedBackend, owner)) continue;
      const selection = read(storage, key, true);
      if (!selection) throw new Error("A local draft disappeared while it was being read.");
      if (selection.draft) drafts.push({ frontendId: owner, selection });
    }
    return drafts;
  }

  function list() {
    return matching((storedBackend) => storedBackend === backend);
  }

  function listOwn(scope: "current" | "all" = "current") {
    return matching(
      (storedBackend, owner) =>
        owner === frontendId && (scope === "all" || storedBackend === backend),
    ).map(({ selection }) => selection);
  }

  function subscribe(listener: DraftListener) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  return {
    owns: (owner: string) => owner === frontendId,
    load,
    save,
    saveNew,
    list,
    listOwn,
    loadSelection,
    saveSelection,
    subscribe,
    captureOwn,
    removeCaptured,
  };
}
