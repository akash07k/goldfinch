import { useEffect, useState, type MouseEvent } from "react";
import type { ConversationSelection } from "contracts";
import { Button } from "@/components/ui/button";
import type { createDraftCoordinator, RemoteDraft } from "./draft-coordination";

type Coordinator = ReturnType<typeof createDraftCoordinator>;

export function RemoteDraftDelete({
  coordinator,
  owner,
  selection,
  index,
  onSelect,
}: {
  coordinator: Coordinator;
  owner: string;
  selection: ConversationSelection;
  index: number;
  onSelect: (target: RemoteDraft, button: HTMLButtonElement) => void;
}) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<
    | { selection: ConversationSelection; target: RemoteDraft }
    | { selection: ConversationSelection; error: string }
  >();
  const current = result?.selection === selection ? result : undefined;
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
        type="button"
        variant="outline"
        aria-label={`Delete saved draft ${index + 1} for ${selection.sessionFile}`}
        disabled={!current || !("target" in current)}
        onClick={select}
      >
        Delete saved draft
      </Button>
      {!current && <span role="status">Checking draft owner...</span>}
      {current && "error" in current && (
        <div>
          <p role="alert">Cannot delete saved draft: {current.error}</p>
          <Button
            type="button"
            onClick={() => {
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
