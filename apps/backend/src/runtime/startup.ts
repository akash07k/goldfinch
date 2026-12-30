import { isAbsolute } from "node:path";
import {
  type BackendControl,
  type ClassifiedFeedback,
  type ParentControl,
  resolveFeedbackSettings,
  samePiProfile,
  validateParentControl,
} from "contracts";
import { startBackendLogging } from "../diagnostics/logging";
import { startFoundationListener, type RemoteListenerOptions } from "../server/listener";
import { UploadStorageError } from "../server/connection/uploads";
import { loadSettings, SettingsChangedError, SettingsLoadError } from "../settings/settings";
import { activatePiProfile } from "../pi/sessions/pi-profile";

type Start = Extract<ParentControl, { type: "start" }>;
type FailureKind = Extract<BackendControl, { type: "startup-failure" }>["kind"];

export class BackendStartupError extends Error {
  constructor(
    readonly kind: FailureKind,
    message: string,
    readonly path: string | undefined,
    cause: unknown,
  ) {
    super(message, { cause });
  }
}

export class BackendRuntimeError extends Error {
  constructor(
    readonly kind: "logging" | "operation" | "native-log-level" | "native-feedback",
    cause: unknown,
  ) {
    super(
      kind === "logging"
        ? "Backend logging failed."
        : kind === "operation"
          ? "A backend operation failed."
          : kind === "native-log-level"
            ? "Cannot update the native logging level."
            : "Cannot send native feedback.",
      { cause },
    );
  }
}

function failureReason(error: unknown): string {
  let current = error;
  for (let depth = 0; depth < 4 && current instanceof Error; depth++) {
    if (current instanceof SettingsChangedError) return "conflict";
    if (current instanceof SettingsLoadError && current.kind === "invalid") return "invalid-data";
    if (current instanceof SyntaxError) return "invalid-data";
    if ("code" in current) {
      switch (current.code) {
        case "NO_MODEL_AVAILABLE":
          return "no-model-available";
        case "EACCES":
        case "EPERM":
        case "ENOENT":
        case "ENOSPC":
        case "EROFS":
        case "EBUSY":
        case "EIO":
          return current.code;
      }
    }
    if (current instanceof TypeError) return "type-error";
    if (current instanceof RangeError) return "range-error";
    if (current instanceof ReferenceError) return "reference-error";
    current = current.cause;
  }
  return "operation-failed";
}

export async function startBackendRuntime(
  request: Start,
  signal: AbortSignal,
  reportError: (error: Error) => void,
  setNativeDebug: ((debug: boolean) => Promise<void>) | undefined,
  onFeedback?: (event: ClassifiedFeedback) => void,
  remote?: RemoteListenerOptions,
  onLocalNetworkStatus?: (status: { active: boolean; error?: string }) => void,
  onSessionName?: (sessionId: string, name?: string) => void,
) {
  signal.throwIfAborted();
  const start = validateParentControl(request);
  if (
    start.type !== "start" ||
    !isAbsolute(start.dataRoot) ||
    !isAbsolute(start.runDirectory) ||
    !isAbsolute(start.soundsDirectory) ||
    (start.frontendDirectory !== undefined && !isAbsolute(start.frontendDirectory))
  ) {
    throw new BackendStartupError(
      "control",
      "Backend startup paths must be absolute",
      undefined,
      request,
    );
  }

  let settings: Awaited<ReturnType<typeof loadSettings>>;
  try {
    settings = await loadSettings(start.dataRoot);
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof SettingsLoadError) {
      throw new BackendStartupError(
        error.kind === "invalid" ? "invalid-settings" : "settings-io",
        error.kind === "invalid" ? error.reason : "Cannot read or create settings.",
        error.path,
        error,
      );
    }
    throw error;
  }
  signal.throwIfAborted();
  const debug = settings.settings.logging.debug;
  let logging: Awaited<ReturnType<typeof startBackendLogging>>;
  try {
    logging = await startBackendLogging(start.runDirectory, start.runId, debug, (error) =>
      reportError(new BackendRuntimeError("logging", error)),
    );
    logging.setFullPayload(debug && (settings.settings.logging.fullPayload ?? false));
  } catch (error) {
    signal.throwIfAborted();
    throw new BackendStartupError(
      "logging",
      "Cannot initialize backend logging.",
      start.runDirectory,
      error,
    );
  }
  logging.logger.debug("Backend startup started");

  async function saveSettings(
    preference:
      | "debug"
      | "composer"
      | "session-roots"
      | "navigation"
      | "accessibility"
      | "local-network"
      | "providers"
      | "pi-profile",
    value: unknown,
  ) {
    try {
      return await settings.save(value);
    } catch (error) {
      logging.logger.error("Backend operation failed", {
        operation: "settings-save",
        preference,
        reason: failureReason(error),
      });
      throw error;
    }
  }

  let listener: Awaited<ReturnType<typeof startFoundationListener>> | undefined;
  let profile: Awaited<ReturnType<typeof activatePiProfile>> | undefined;
  try {
    signal.throwIfAborted();
    try {
      profile = await activatePiProfile(
        start.dataRoot,
        settings.settings.piProfile ?? { kind: "shared" },
      );
    } catch (error) {
      throw new BackendStartupError(
        "settings-io",
        error instanceof Error ? error.message : "Cannot initialize the Pi profile.",
        undefined,
        error,
      );
    }
    const activeProfile = profile;
    try {
      listener = await startFoundationListener(
        start.soundsDirectory,
        () => ({
          type: "foundation-state",
          appVersion: start.appVersion,
          runtime: { os: process.platform, arch: process.arch, bunVersion: Bun.version },
          settings: settings.settings,
        }),
        (error, operation) => {
          logging.logger.error("Backend operation failed", {
            operation,
            reason: failureReason(error),
          });
          if (operation !== "server-request" && operation !== "selection-load") {
            reportError(new BackendRuntimeError("operation", error));
          }
        },
        async (debug, fullPayload) => {
          if (!debug && fullPayload) throw new Error("Full payload requires debug logging.");
          const saved = await saveSettings("debug", {
            ...settings.settings,
            logging: { debug, fullPayload },
          });
          logging.setDebug(saved.logging.debug);
          logging.setFullPayload(saved.logging.fullPayload ?? false);
          if (!setNativeDebug) return { settings: saved, nativeLogLevel: "unavailable" };
          try {
            await setNativeDebug(debug);
            return { settings: saved, nativeLogLevel: "sent" };
          } catch (error) {
            logging.logger.error("Backend operation failed", {
              operation: "native-log-level",
              reason: failureReason(error),
            });
            reportError(new BackendRuntimeError("native-log-level", error));
            return { settings: saved, nativeLogLevel: "failed" };
          }
        },
        start.dataRoot,
        (sendKey, busySend, questionPresentation, editLatestKey, questionContextExpanded) =>
          saveSettings("composer", {
            ...settings.settings,
            composer: {
              ...settings.settings.composer,
              sendKey,
              ...(busySend && { busySend }),
              ...(questionPresentation && { questionPresentation }),
              ...(editLatestKey && { editLatestKey }),
              ...(questionContextExpanded !== undefined && { questionContextExpanded }),
            },
          }),
        (roots) => saveSettings("session-roots", { ...settings.settings, sessionRoots: roots }),
        (navigation) => saveSettings("navigation", { ...settings.settings, navigation }),
        (action) =>
          saveSettings("accessibility", { ...settings.settings, [action.kind]: action.value }),
        onFeedback,
        logging.logger,
        (enabled) =>
          saveSettings("providers", {
            ...settings.settings,
            providers: { automaticCatalogRefresh: enabled },
          }),
        remote,
        remote
          ? undefined
          : {
              frontendDirectory: start.frontendDirectory,
              onChange: onLocalNetworkStatus,
              save: async (localNetwork) => {
                await saveSettings("local-network", { ...settings.settings, localNetwork });
              },
            },
        onSessionName,
        {
          status: () => {
            const choice = settings.settings.piProfile ?? { kind: "shared" };
            return {
              choice,
              activeDirectory: activeProfile.activeDirectory,
              environmentOverride: activeProfile.overridden,
              pendingRestart:
                !activeProfile.overridden && !samePiProfile(choice, activeProfile.startupChoice),
            };
          },
          save: async (choice) => {
            await saveSettings("pi-profile", { ...settings.settings, piProfile: choice });
          },
        },
      );
    } catch (error) {
      signal.throwIfAborted();
      logging.logger.error("Backend operation failed", {
        operation: "listener-start",
        reason: failureReason(error),
      });
      throw new BackendStartupError(
        "listener",
        error instanceof UploadStorageError ? error.message : "Cannot start the backend listener.",
        undefined,
        error,
      );
    }
    signal.throwIfAborted();
    logging.logger.info("Backend ready", {
      version: start.appVersion,
      endpoint: listener.endpoint,
    });
  } catch (error) {
    const errors: unknown[] = [error];
    if (listener) {
      try {
        await listener.close();
      } catch (closeError) {
        errors.push(closeError);
      }
    }
    try {
      await logging.close();
    } catch (closeError) {
      errors.push(closeError);
    }
    profile?.release();
    if (errors.length > 1) throw new AggregateError(errors, "Backend startup and cleanup failed");
    throw error;
  }

  let closing: Promise<void> | undefined;
  return {
    endpoint: listener.endpoint,
    debug,
    feedbackMute() {
      const { soundMuted, progressSpeechMuted } = resolveFeedbackSettings(
        settings.settings.feedback,
      );
      return { soundMuted, progressSpeechMuted };
    },
    beginDeletion: listener.beginDeletion,
    finishDeletion: listener.finishDeletion,
    prepareQuit: listener.prepareQuit,
    cancelQuit: listener.cancelQuit,
    close() {
      return (closing ??= (async () => {
        try {
          logging.logger.debug("Backend shutdown started");
          try {
            await listener.close();
          } catch (error) {
            logging.logger.error("Backend operation failed", {
              operation: "listener-close",
              reason: failureReason(error),
            });
            try {
              await logging.close();
            } catch (closeError) {
              throw new AggregateError(
                [error, closeError],
                "Backend listener and logging shutdown failed",
              );
            }
            throw error;
          }
          logging.logger.debug("Backend shutdown completed");
          await logging.close();
        } finally {
          profile?.release();
        }
      })());
    },
  };
}
