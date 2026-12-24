import { useCallback, useEffect, useState, type RefObject } from "react";
import type { ClassifiedConversationFeedback } from "contracts";
import { captureRequestOwner, isRemoteMode } from "../platform/http";
import { hasDesktop } from "../platform/platform";
import { announceForeground, isForeground } from "./foreground-announcement";
import { rememberForeground } from "./foreground-history";
import {
  createRemoteSoundPlayer,
  SoundBlockedError,
  type RemoteSoundPlayer,
} from "./remote-sounds";
import { useDeferredErrorToast } from "./use-deferred-error-toast";
import { sessionMessage } from "../sessions/session-names";
import type { SessionReferences } from "../sessions/session-references";
import { errorText as detail } from "../error-text";

const alreadyReported = (error: unknown) => error instanceof SoundBlockedError && error.repeated;

export function deliverRemoteFeedback(
  event: ClassifiedConversationFeedback,
  player: RemoteSoundPlayer,
  report: (message: string) => void,
  selectedSession?: () => string | undefined,
  sessionLabel?: { original: string; current: () => string },
) {
  const owner = captureRequestOwner();
  const announce = () => {
    if (owner() && event.speech) {
      const short =
        !selectedSession || selectedSession() === event.sessionId
          ? event.foregroundMessage
          : undefined;
      announceForeground(
        short ??
          (sessionLabel
            ? sessionMessage(event.message, sessionLabel.original, sessionLabel.current())
            : event.message),
      );
    }
  };
  if (!event.sound) {
    announce();
    return;
  }
  const playing = player.play(event.kind, event.soundTheme);
  if (event.soundOrder === "simultaneous") announce();
  void playing.then(
    () => {
      if (event.soundOrder === "sound-first") announce();
    },
    (error: unknown) => {
      if (!owner()) return;
      if (!alreadyReported(error)) report(`Cannot play sound: ${detail(error)}`);
      if (event.soundOrder === "sound-first") announce();
    },
  );
}

export function useRemoteSounds(
  selectedSession?: RefObject<string | undefined>,
  references?: SessionReferences,
) {
  const { report } = useDeferredErrorToast();
  const [blocked, setBlocked] = useState(false);
  const [revision, setRevision] = useState(0);
  const [player] = useState(() => createRemoteSoundPlayer(report, () => setBlocked(true)));
  const feedback = useCallback(
    (event: ClassifiedConversationFeedback, original?: string) => {
      if (!hasDesktop() || isRemoteMode()) {
        const label = references && original ? references.capture(event.sessionId) : undefined;
        deliverRemoteFeedback(
          event,
          player,
          report,
          selectedSession ? () => selectedSession.current : undefined,
          label && original ? { original, current: label } : undefined,
        );
      }
    },
    [player, references, report, selectedSession],
  );
  const enable = useCallback(
    async (onEnabled: () => boolean) => {
      try {
        await player.enable();
        const focusSaysIt = onEnabled();
        setBlocked(false);
        setRevision((value) => value + 1);
        // Moving focus to the status already reads it, so only keep it for repeat.
        if (focusSaysIt) rememberForeground("Sounds enabled.");
        else announceForeground("Sounds enabled.");
      } catch (error) {
        report(`Cannot enable sounds: ${detail(error)}`);
      }
    },
    [player, report],
  );
  useEffect(() => () => player.close(), [player]);
  return { player, blocked, revision, enable, feedback, report };
}

export function useRemoteGenerationSound(
  player: RemoteSoundPlayer | undefined,
  enabled: boolean,
  theme: string,
  pauseMs: number | undefined,
  revision: number,
  report: (message: string) => void,
) {
  useEffect(() => {
    if (!player || !enabled) return;
    let active: AbortController | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      active?.abort();
      active = undefined;
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
    };
    const start = () => {
      if (active || !isForeground()) return;
      const current = new AbortController();
      active = current;
      const play = async () => {
        try {
          let started = performance.now();
          await player.play("generation", theme, current.signal, () => {
            started = performance.now();
          });
          if (!current.signal.aborted) {
            const delay = pauseMs ?? Math.max(0, 2_000 - (performance.now() - started));
            timer = setTimeout(() => void play(), delay);
          }
        } catch (error) {
          if (!current.signal.aborted) {
            active = undefined;
            if (!alreadyReported(error)) report(`Cannot play generation sound: ${detail(error)}`);
          }
        }
      };
      void play();
    };
    const visibility = () => {
      if (isForeground()) start();
      else stop();
    };
    window.addEventListener("focus", start);
    window.addEventListener("blur", stop);
    document.addEventListener("visibilitychange", visibility);
    start();
    return () => {
      stop();
      window.removeEventListener("focus", start);
      window.removeEventListener("blur", stop);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [player, enabled, theme, pauseMs, revision, report]);
}
