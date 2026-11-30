import { useCallback, type Dispatch, type RefObject, type SetStateAction } from "react";
import type { ConversationState } from "contracts";
import { announceForeground } from "../../feedback/foreground-announcement";
import { toastForeground } from "../../feedback/foreground-toast";
import { captureRequestOwner } from "../../platform/http";
import type { DraftWriter } from "./local-draft-writer";
import type { PendingSend } from "./use-draft-quit";

type Receipt = NonNullable<NonNullable<ConversationState["session"]>["recalls"]>[number];

export function useRestoreRecall({
  pendingSend,
  uncertainSend,
  writer,
  latestRef,
  revisionRef,
  setText,
  active,
  cwd,
}: {
  pendingSend: RefObject<PendingSend | undefined>;
  uncertainSend: RefObject<boolean>;
  writer: DraftWriter;
  latestRef: RefObject<string>;
  revisionRef: RefObject<number>;
  setText: Dispatch<SetStateAction<string>>;
  active: RefObject<boolean>;
  cwd: string;
}) {
  return useCallback(
    async (receipt: Receipt, confirmed: boolean) => {
      const ownerIsCurrent = captureRequestOwner();
      const outcome = await pendingSend.current?.result;
      if (!ownerIsCurrent()) throw new Error("Queue recall was interrupted; review recovery.");
      if (writer.isPaused()) throw new Error("Review the draft conflict before restoring.");
      if (!confirmed && (outcome === "uncertain" || uncertainSend.current)) {
        throw new Error("The previous send needs review. Review the draft before restoring.");
      }
      const recalled = [...receipt.steering, ...receipt.followUp].filter(Boolean).join("\n\n");
      if (recalled) {
        const draft = [recalled, latestRef.current].filter(Boolean).join("\n\n");
        latestRef.current = draft;
        revisionRef.current++;
        setText(draft);
        writer.update(draft);
      }
      const message = recalled
        ? "Queued messages recalled to the draft. Queued images, if any, were not restored and need reattaching."
        : "Queued messages had no text to restore. Queued images, if any, were not restored and need reattaching.";
      if (active.current) announceForeground(message);
      else toastForeground(`${message} Session: ${cwd}`, "info");
    },
    [active, cwd, latestRef, pendingSend, revisionRef, setText, uncertainSend, writer],
  );
}
