import { useEffect, useRef, useState, type MouseEvent } from "react";
import type { ConversationSelection } from "contracts";
import { Button } from "@/components/ui/button";
import { announceForeground } from "../../feedback/foreground-announcement";
import type { createDraftCoordinator, RemoteDraft } from "./draft-coordination";

type Coordinator = ReturnType<typeof createDraftCoordinator>;

export function RemoteDraftDelete({
  coordinator,
  owner,
  selection,
  index,
  folder,
  onSelect,
}: {
  coordinator: Coordinator;
  owner: string;
  selection: ConversationSelection;
  index: number;
  folder: string;
  onSelect: (target: RemoteDraft, button: HTMLButtonElement) => void;
}) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<
    | { selection: ConversationSelection; target: RemoteDraft }
    | { selection: ConversationSelection; error: string }
  >();
  const current = result?.selection === selection ? result : undefined;
  const deleteButton = useRef<HTMLButtonElement>(null);
  // A status region inserted with its text is often not spoken, so a retry announces it.
  // Opening the list does not: every saved draft would say it at once.
  useEffect(() => {
    const abort = new AbortController();
    void coordinator.capture(owner, selection, abort.signal).then(
      (target) => {
        if (!abort.signal.aborted) setResult({ selection, target });
      },
      (error: unknown) => {
        if (!abort.signal.aborted)
          setResult({ selection, error: error instanceof Error ? error.message : String(error) });
      },
    );
    return () => abort.abort();
  }, [coordinator, owner, selection, attempt]);

  function select(event: MouseEvent<HTMLButtonElement>) {
    if (current && "target" in current) onSelect(current.target, event.currentTarget);
  }

  return (
    <>
      <Button
        ref={deleteButton}
        type="button"
        variant="outline"
        aria-label={`Delete saved draft ${index + 1} in ${folder}`}
        disabled={!current || !("target" in current)}
        onClick={select}
      >
        Delete saved draft
      </Button>
      {!current && <span>Checking draft owner...</span>}
      {current && "error" in current && (
        <div>
          <p role="alert">Cannot delete saved draft: {current.error}</p>
          <Button
            type="button"
            aria-label={`Retry draft owner for saved draft ${index + 1}`}
            onClick={() => {
              // This button goes away while the owner is checked again.
              deleteButton.current?.focus();
              announceForeground("Checking draft owner...");
              setResult(undefined);
              setAttempt((value) => value + 1);
            }}
          >
            Retry draft owner
          </Button>
        </div>
      )}
    </>
  );
}
