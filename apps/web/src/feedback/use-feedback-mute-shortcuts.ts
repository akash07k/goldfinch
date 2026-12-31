import { useEffect } from "react";
import { modalOpen } from "../sessions/session-shortcuts";
import { announceForeground } from "./foreground-announcement";
import type { FeedbackMuteState } from "./use-feedback-mute";

export function useFeedbackMuteShortcuts(mute: FeedbackMuteState, nativeConnected?: boolean) {
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        event.repeat ||
        event.isComposing ||
        event.keyCode === 229 ||
        event.metaKey ||
        event.getModifierState("AltGraph") ||
        (event.key.toLowerCase() !== "m" && event.code !== "KeyM") ||
        modalOpen()
      )
        return;
      const sounds = event.altKey && event.shiftKey && !event.ctrlKey;
      const progress = event.altKey && event.ctrlKey && !event.shiftKey;
      if (!sounds && !progress) return;
      event.preventDefault();
      if (!mute.loaded) {
        announceForeground("Mute controls are unavailable until settings load.");
      } else if (sounds) {
        mute.toggleSounds();
        announceForeground(
          nativeConnected === undefined
            ? mute.soundMuted
              ? "Sounds unmuted."
              : "Sounds muted."
            : `Sound ${mute.soundMuted ? "unmute" : "mute"} requested.${
                nativeConnected ? "" : " Reconnect desktop feedback to apply it locally."
              }`,
        );
      } else {
        mute.toggleProgressSpeech();
        announceForeground(
          nativeConnected === undefined
            ? mute.progressSpeechMuted
              ? "Progress speech unmuted."
              : "Progress speech muted."
            : `Progress speech ${mute.progressSpeechMuted ? "unmute" : "mute"} requested.${
                nativeConnected ? "" : " Reconnect desktop feedback to apply it locally."
              }`,
        );
      }
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [mute, nativeConnected]);
}
