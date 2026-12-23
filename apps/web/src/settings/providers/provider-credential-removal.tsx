import { useId, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { isUnhandledEscape } from "@/escape-key";

export function ProviderCredentialRemoval({
  name,
  id,
  unavailable,
  onRemove,
}: {
  name: string;
  id: string;
  unavailable: boolean;
  onRemove: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const keep = useRef<HTMLButtonElement>(null);
  const returning = useRef(false);
  const questionId = useId();
  const warningId = useId();

  useLayoutEffect(() => {
    if (confirming) keep.current?.focus();
    else if (returning.current) {
      trigger.current?.focus();
      returning.current = false;
    }
  }, [confirming]);

  function cancel() {
    returning.current = true;
    setConfirming(false);
  }

  return (
    <div data-credential-provider={id}>
      <div hidden={confirming}>
        <Button
          ref={trigger}
          type="button"
          variant="outline"
          disabled={unavailable}
          onClick={() => setConfirming(true)}
        >
          Remove stored credential
        </Button>
      </div>
      {confirming && (
        <section
          aria-labelledby={questionId}
          onKeyDown={(event) => {
            if (unavailable || !isUnhandledEscape(event.nativeEvent)) return;
            event.preventDefault();
            event.stopPropagation();
            cancel();
          }}
        >
          <h4 id={questionId}>
            Remove the stored credential for {name} ({id})?
          </h4>
          <Button type="button" disabled={unavailable} onClick={onRemove}>
            Confirm credential removal
          </Button>
          <Button
            ref={keep}
            type="button"
            variant="outline"
            aria-keyshortcuts="Alt+C"
            aria-describedby={`${questionId} ${warningId}`}
            disabled={unavailable}
            onClick={cancel}
          >
            Keep credential
          </Button>
        </section>
      )}
      <p id={warningId} className="text-sm text-muted-foreground">
        Removing the stored auth.json credential does not revoke it remotely. Environment or
        models.json configuration may still authenticate this provider.
      </p>
    </div>
  );
}
