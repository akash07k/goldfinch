import { Button } from "@/components/ui/button";
import type { useExtensionEditor } from "./use-extension-editor";

export function ExtensionEditorStatus({
  control,
}: {
  control: ReturnType<typeof useExtensionEditor>;
}) {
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
          <Button type="button" disabled={!control.canClaim} onClick={control.claim}>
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
              <Button type="button" onClick={() => void control.dismissUncertain()}>
                I reviewed this update
              </Button>
            </>
          ) : !control.claimNeeded ? (
            <Button type="button" onClick={control.retry}>
              Retry editor update
            </Button>
          ) : null}
        </div>
      )}
    </>
  );
}
