import { useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";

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
  const heading = useRef<HTMLHeadingElement>(null);
  const returning = useRef(false);

  useLayoutEffect(() => {
    if (confirming) heading.current?.focus();
    else if (returning.current) {
      trigger.current?.focus();
      returning.current = false;
    }
  }, [confirming]);

  return (
    <div data-credential-provider={id}>
      <div hidden={confirming}>
        <Button
          ref={trigger}
          type="button"
          variant="outline"
          disabled={unavailable}
          focusableWhenDisabled
          className="data-disabled:opacity-50"
          onClick={() => setConfirming(true)}
        >
          Remove stored credential
        </Button>
      </div>
      {confirming && (
        <section aria-labelledby="credential-removal-heading">
          <h4 id="credential-removal-heading" ref={heading} tabIndex={-1}>
            Remove the stored credential for {name} ({id})?
          </h4>
          <Button
            type="button"
            disabled={unavailable}
            focusableWhenDisabled
            className="data-disabled:opacity-50"
            onClick={onRemove}
          >
            Confirm credential removal
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={unavailable}
            focusableWhenDisabled
            className="data-disabled:opacity-50"
            onClick={() => {
              returning.current = true;
              setConfirming(false);
            }}
          >
            Keep credential
          </Button>
        </section>
      )}
      <p className="text-sm text-muted-foreground">
        Removing the stored auth.json credential does not revoke it remotely. Environment or
        models.json configuration may still authenticate this provider.
      </p>
    </div>
  );
}
