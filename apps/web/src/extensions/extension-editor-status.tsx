import { Button } from "@/components/ui/button";
import { focusMessageBoxWhenRemoved } from "../composer/focus-when-removed";
import { useRetryFocus } from "../settings/use-retry-focus";
import type { useExtensionEditor } from "./use-extension-editor";

export function ExtensionEditorStatus({
  control,
}: {
  control: ReturnType<typeof useExtensionEditor>;
}) {
  // Each of these buttons removes itself once it has worked.
  const keepFocus = useRetryFocus(() => document.getElementById("conversation-draft"));
  return (
    <>
      {control.notice && <p>{control.notice}</p>}
      {control.claimNeeded && (
        <div>
          <p>Review and claim this extension update if the originating frontend cannot apply it.</p>
          <p>
            {control.claimAction?.method === "replace"
              ? "Replace your draft with:"
              : "Paste into your draft:"}
          </p>
          <pre>{control.claimAction?.text}</pre>
          <Button
            ref={focusMessageBoxWhenRemoved}
            type="button"
            disabled={!control.canClaim}
            onClick={(event) => {
              keepFocus(event.currentTarget);
              control.claim();
            }}
          >
            Claim editor update
          </Button>
        </div>
      )}
      {control.issue && (
        <div>
          <p>{control.issue}</p>
          {control.uncertain ? (
            <>
              <pre>{control.uncertainAction?.text}</pre>
              <Button
                ref={focusMessageBoxWhenRemoved}
                type="button"
                onClick={(event) => {
                  keepFocus(event.currentTarget);
                  void control.dismissUncertain();
                }}
              >
                I reviewed this update
              </Button>
            </>
          ) : !control.claimNeeded ? (
            <Button
              ref={focusMessageBoxWhenRemoved}
              type="button"
              onClick={(event) => {
                keepFocus(event.currentTarget);
                control.retry();
              }}
            >
              Retry editor update
            </Button>
          ) : null}
        </div>
      )}
    </>
  );
}
