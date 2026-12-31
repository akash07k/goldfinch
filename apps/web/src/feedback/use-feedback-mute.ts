import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { resolveFeedbackSettings, type FeedbackSettings } from "contracts";

type MuteSource = "persisted" | "runtime";

export type ProgressMuteSnapshot = {
  muted: boolean;
  revision: number;
  synchronizedConnection?: string;
};

export function useFeedbackMute(settings: FeedbackSettings | undefined, loaded: boolean) {
  const [soundOverride, setSoundOverride] = useState<boolean>();
  const [progressSpeechOverride, setProgressSpeechOverride] = useState<boolean>();
  const resolved = resolveFeedbackSettings(settings);
  const soundMuted = soundOverride ?? resolved.soundMuted;
  const progressSpeechMuted = progressSpeechOverride ?? resolved.progressSpeechMuted;
  const progressState = useRef<ProgressMuteSnapshot>({ muted: progressSpeechMuted, revision: 0 });
  useLayoutEffect(() => {
    if (progressState.current.muted !== progressSpeechMuted) {
      progressState.current = {
        muted: progressSpeechMuted,
        revision: progressState.current.revision + 1,
      };
    }
  }, [progressSpeechMuted]);
  const currentProgress = useCallback(() => progressState.current, []);
  const synchronizeProgress = useCallback((connection: string, revision: number) => {
    if (progressState.current.revision === revision) {
      progressState.current = { ...progressState.current, synchronizedConnection: connection };
    }
  }, []);
  const reconcile = useCallback(
    (previous: FeedbackSettings | undefined, saved: FeedbackSettings | undefined) => {
      const before = resolveFeedbackSettings(previous);
      const after = resolveFeedbackSettings(saved);
      if (before.soundMuted !== after.soundMuted) setSoundOverride(undefined);
      if (before.progressSpeechMuted !== after.progressSpeechMuted)
        setProgressSpeechOverride(undefined);
    },
    [],
  );
  return {
    loaded,
    soundMuted,
    progressSpeechMuted,
    currentProgress,
    synchronizeProgress,
    soundSource: (soundOverride === undefined ? "persisted" : "runtime") as MuteSource,
    progressSpeechSource: (progressSpeechOverride === undefined
      ? "persisted"
      : "runtime") as MuteSource,
    toggleSounds() {
      setSoundOverride((previous) => !(previous ?? resolved.soundMuted));
    },
    toggleProgressSpeech() {
      setProgressSpeechOverride((previous) => !(previous ?? resolved.progressSpeechMuted));
    },
    reconcile,
  };
}

export type FeedbackMuteState = Omit<
  ReturnType<typeof useFeedbackMute>,
  "currentProgress" | "synchronizeProgress"
>;

export function useDesktopMute(
  connection: string | null,
  loaded: boolean,
  soundMuted: boolean,
  progressSpeechMuted: boolean,
  report: (message: string) => void,
  currentProgress: () => ProgressMuteSnapshot,
  synchronizeProgress: (connection: string, revision: number) => void,
) {
  const [error, setError] = useState<{
    connection: string | null;
    loaded: boolean;
    message: string;
  }>({
    connection,
    loaded,
    message: "",
  });
  if (error.connection !== connection || error.loaded !== loaded) {
    setError({ connection, loaded, message: connection && loaded ? "" : error.message });
  }
  const binding = useRef<{ connection: string; tail: Promise<void>; revision: number }>(undefined);

  useEffect(() => {
    if (!connection || !loaded) return;
    const current = { connection, tail: Promise.resolve(), revision: 0 };
    binding.current = current;
    return () => {
      if (binding.current === current) binding.current = undefined;
    };
  }, [connection, loaded]);

  useEffect(() => {
    const current = binding.current;
    if (!current) return;
    const core = window.__TAURI__?.core;
    const revision = ++current.revision;
    if (!core) {
      const message = "Cannot update desktop feedback mute: desktop is unavailable.";
      void Promise.resolve().then(() => {
        if (binding.current !== current) return;
        if (revision === current.revision) setError((error) => ({ ...error, message }));
      });
      report(message);
      return;
    }
    const progressRevision = currentProgress().revision;
    current.tail = current.tail
      .then(async () => {
        if (binding.current !== current) return;
        const results = await Promise.allSettled([
          core.invoke("plugin:desktop|feedback_sound_muted", {
            connection: current.connection,
            muted: soundMuted,
          }),
          core.invoke("plugin:desktop|feedback_progress_speech_muted", {
            connection: current.connection,
            muted: progressSpeechMuted,
          }),
        ]);
        if (binding.current !== current) return;
        if (results[1].status === "fulfilled")
          synchronizeProgress(current.connection, progressRevision);
        const failures: string[] = [];
        for (const [index, result] of results.entries()) {
          if (result.status !== "rejected") continue;
          const error: unknown = result.reason;
          failures.push(
            `Cannot update ${index === 0 ? "sound" : "progress speech"} mute: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
        for (const failure of failures) report(failure);
        if (revision === current.revision)
          setError((error) => ({
            ...error,
            message: failures.length
              ? "Desktop mute could not be synchronized. Mute controls show requested settings."
              : "",
          }));
      })
      .catch((error: unknown) => {
        if (binding.current === current) {
          report(
            `Cannot update desktop feedback mute: ${error instanceof Error ? error.message : String(error)}`,
          );
          if (revision === current.revision)
            setError((error) => ({
              ...error,
              message:
                "Desktop mute could not be synchronized. Mute controls show requested settings.",
            }));
        }
      });
  }, [
    connection,
    loaded,
    soundMuted,
    progressSpeechMuted,
    report,
    currentProgress,
    synchronizeProgress,
  ]);

  return error.message;
}
