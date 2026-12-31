import { useCallback, useEffect, useRef, type Dispatch, type SetStateAction } from "react";
import type {
  ComposerBusySend,
  ComposerEditLatestKey,
  ComposerSendKey,
  FoundationStateEvent,
  QuestionPresentation,
} from "contracts";
import { announceForeground } from "../feedback/foreground-announcement";
import { toastForeground } from "../feedback/foreground-toast";
import { saveComposerSendKey, type Connection } from "../platform/foundation";
import { modalOpen } from "../sessions/session-shortcuts";

export function useComposerSendSettings(
  state: FoundationStateEvent | undefined,
  setState: Dispatch<SetStateAction<FoundationStateEvent | undefined>>,
  connection: Connection,
) {
  const savingSendKey = useRef(false);
  const saveSendKey = useCallback(
    async (
      sendKey: ComposerSendKey,
      busySend?: ComposerBusySend,
      questionPresentation?: QuestionPresentation,
      editLatestKey?: ComposerEditLatestKey,
      questionContextExpanded?: boolean,
    ) => {
      const previous = state?.settings.composer;
      const saved = await saveComposerSendKey(
        sendKey,
        busySend,
        questionPresentation,
        editLatestKey,
        questionContextExpanded,
      );
      setState((current) =>
        current &&
        current.settings.composer?.sendKey === previous?.sendKey &&
        current.settings.composer?.busySend === previous?.busySend &&
        current.settings.composer?.questionPresentation === previous?.questionPresentation &&
        current.settings.composer?.questionContextExpanded === previous?.questionContextExpanded &&
        current.settings.composer?.editLatestKey === previous?.editLatestKey
          ? { ...current, settings: { ...current.settings, composer: saved.composer } }
          : current,
      );
    },
    [state?.settings.composer, setState],
  );

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        event.repeat ||
        event.isComposing ||
        event.keyCode === 229 ||
        event.key !== "Enter" ||
        !event.altKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.metaKey ||
        modalOpen()
      )
        return;
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        target.id !== "conversation-draft" &&
        (target.matches("input, textarea, select") || target.isContentEditable)
      )
        return;
      event.preventDefault();
      // A focused tree row or folder must not also act on the Enter.
      event.stopPropagation();
      if (!state || connection !== "connected") {
        announceForeground("Cannot change the send shortcut while disconnected.");
        return;
      }
      if (savingSendKey.current) {
        announceForeground("Wait for the send shortcut to be saved.");
        return;
      }
      savingSendKey.current = true;
      const next = state.settings.composer?.sendKey === "ctrl-enter" ? "enter" : "ctrl-enter";
      void saveSendKey(next)
        .then(() =>
          announceForeground(
            next === "enter"
              ? "Send shortcut saved. Enter sends."
              : "Send shortcut saved. Ctrl+Enter sends.",
          ),
        )
        .catch((error: unknown) =>
          toastForeground(
            `Cannot save the send shortcut: ${error instanceof Error ? error.message : String(error)}`,
            "error",
          ),
        )
        .finally(() => {
          savingSendKey.current = false;
        });
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [state, connection, saveSendKey]);

  return saveSendKey;
}
