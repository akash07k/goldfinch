import { useEffect, useRef, useState } from "react";
import { toastForeground } from "../../feedback/foreground-toast";
import { createRemoteSoundPlayer, type RemoteSoundPlayer } from "../../feedback/remote-sounds";

type Cue = Parameters<RemoteSoundPlayer["play"]>[0];

export function useSoundPreview(active: boolean) {
  const [player] = useState(() =>
    createRemoteSoundPlayer(
      (message) => toastForeground(message, "error"),
      () => {},
    ),
  );
  const [playing, setPlaying] = useState<Cue>();
  const current = useRef<{ cue: Cue; controller: AbortController }>(undefined);

  useEffect(() => {
    if (!active) {
      // oxlint-disable-next-line react/set-state-in-effect -- Reset the action when Settings is hidden.
      setPlaying(undefined);
    }
    return () => {
      current.current?.controller.abort();
      current.current = undefined;
      player.close();
    };
  }, [active, player]);

  function preview(cue: Cue, theme: string) {
    const previous = current.current;
    if (previous) {
      previous.controller.abort();
      current.current = undefined;
      player.close();
    }
    if (previous?.cue === cue) {
      setPlaying(undefined);
      return;
    }
    const request = { cue, controller: new AbortController() };
    current.current = request;
    setPlaying(cue);
    void (async () => {
      try {
        await player.enable();
        if (!request.controller.signal.aborted)
          await player.play(cue, theme, request.controller.signal);
      } catch (error) {
        if (!request.controller.signal.aborted)
          toastForeground(
            `Cannot preview sound: ${error instanceof Error ? error.message : String(error)}`,
            "error",
          );
      } finally {
        if (current.current === request) {
          current.current = undefined;
          setPlaying(undefined);
        }
      }
    })();
  }

  return { playing, preview };
}
