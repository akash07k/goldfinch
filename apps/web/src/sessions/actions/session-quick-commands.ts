import {
  clearContext,
  loadAssistantText,
  reloadConversation,
} from "../../conversation/conversation";
import { announceForeground } from "../../feedback/foreground-announcement";
import { toastForeground } from "../../feedback/foreground-toast";
import { HttpError } from "../../platform/http";
import { writeClipboardText } from "../../platform/clipboard";
import { useSessionReferences } from "../session-references";

export function useQuickSessionCommand() {
  const references = useSessionReferences();
  return (
    id: string,
    selectedId: string | undefined,
    control: QuickControl,
    argument: string | undefined,
    canPresent: () => boolean,
  ) => quickSessionCommand(id, selectedId, control, argument, canPresent, references.capture(id));
}

type QuickControl = "reload" | "copy" | "clear";

export function quickSessionCommand(
  id: string,
  selectedId: string | undefined,
  control: QuickControl,
  argument: string | undefined,
  canPresent: () => boolean,
  sessionLabel: () => string,
) {
  if (argument) return Promise.reject(new Error(`/${control} takes no arguments.`));
  if (id !== selectedId || !canPresent()) return false;
  return (async () => {
    // The backend notice announces the result.
    if (control === "clear") return clearContext(id);
    if (control === "copy") {
      const text = await loadAssistantText(id);
      if (!canPresent()) throw new Error("The conversation or draft changed.");
      if (!(await writeClipboardText(text))) return "canceled";
      announceForeground("Last assistant response copied.");
      return;
    }
    announceForeground("Reloading Pi resources.");
    try {
      await reloadConversation(id);
    } catch (failure) {
      if (failure instanceof HttpError && (failure.status === 400 || failure.status === 409))
        throw failure;
      const detail = failure instanceof Error ? failure.message : String(failure);
      throw new Error(`${detail} Reload outcome is uncertain; check before retrying.`, {
        cause: failure,
      });
    }
    if (canPresent()) announceForeground("Pi resources reloaded.");
    else toastForeground(`Pi resources reloaded in session ${sessionLabel()}.`, "success");
  })();
}
