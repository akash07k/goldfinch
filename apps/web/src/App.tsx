import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Toolbar } from "@base-ui/react/toolbar";
import {
  createConversationAnnouncements,
  type AccessibilityAction,
  type ComposerSendKey,
  type ComposerBusySend,
  type ConversationState,
  type FoundationStateEvent,
  type NavigationAction,
  type QuestionPresentation,
  type SessionDiscovery,
} from "contracts";
import {
  saveComposerSendKey,
  saveDebug,
  saveNavigation,
  subscribeFoundation,
  type Connection,
} from "./platform/foundation";
import { ConversationView } from "./conversation/conversation-view";
import { desktopAction, hasDesktop } from "./platform/platform";
import { useDesktopStatus } from "./platform/use-desktop-status";
import { useDesktopAvailability } from "./platform/use-desktop-availability";
import { isRemoteMode } from "./platform/http";
import {
  keepUnchanged,
  transcriptMessages,
  type TranscriptMessage,
} from "./transcript/data/transcript-messages";
import {
  isStreamDelta,
  updateTranscript,
  type TranscriptState,
} from "./transcript/data/transcript-state";
import { announceForeground } from "./feedback/foreground-announcement";
import { ForegroundLiveRegion, ForegroundSupportNotice } from "./feedback/foreground-live-region";
import { onHistoryError } from "./feedback/foreground-history";
import { toastForeground } from "./feedback/foreground-toast";
import { BackgroundDiagnostics } from "./feedback/background-diagnostics";
import { useDeferredErrorToast } from "./feedback/use-deferred-error-toast";
import { FeedbackConnectionStatus } from "./feedback/feedback-connection-status";
import { useDesktopFeedback } from "./feedback/use-desktop-feedback";
import { useRemoteSounds } from "./feedback/use-remote-sounds";
import { RemoteSoundControl } from "./feedback/remote-sound-control";
import { saveSessionRoots } from "./sessions/navigation/session-discovery";
import { SessionDiscoveryWarnings } from "./sessions/navigation/session-discovery-warnings";
import { modalOpen, preventShortcutDefault } from "./sessions/session-shortcuts";
import { KeyboardShortcuts } from "./keyboard-shortcuts";
import { sessionPathKey } from "./sessions/session-path";
import { SessionStatus } from "./sessions/presentation/session-status";
import { SessionModels, type SessionControls } from "./sessions/models/session-models";
import { SettingsDialog } from "./settings/settings-dialog";
import { UpdateMenu } from "./settings/updates/update-menu";
import { BrowserReloadNotice } from "./settings/updates/browser-reload-notice";
import { useUpdateVersions } from "./settings/updates/use-update-versions";
import { ConnectionDialog } from "./settings/connection/connection-dialog";
import { ProviderSetupDialog } from "./settings/providers/provider-setup-dialog";
import { saveAccessibility, saveAutomaticCatalogRefresh } from "./settings/settings-api";
import { useStartupComposerFocus } from "./use-startup-composer-focus";
import { useLocalNetwork } from "./settings/local-network/use-local-network";
import { LocalDraftRecovery } from "./composer/draft/local-draft-recovery";
import { NotificationArea } from "./notifications/notification-area";
import { createSessionReferences } from "./sessions/session-references";
import { SessionReferencesProvider } from "./sessions/session-references-provider";

function App() {
  const [sessionReferences] = useState(createSessionReferences);
  const [openQuestion, setOpenQuestion] = useState<{ sessionId: string; id: string } | null>(null);
  const { report: reportNotice } = useDeferredErrorToast();
  const focusStartupComposer = useStartupComposerFocus();
  const [state, setState] = useState<FoundationStateEvent>();
  const [discovery, setDiscovery] = useState<SessionDiscovery>();
  const [discoveryError, setDiscoveryError] = useState("");
  const [conversation, setConversation] = useState<ConversationState>();
  const [messages, setMessages] = useState<TranscriptMessage[]>([]);
  const [transcriptError, setTranscriptError] = useState("");
  const [subscription, setSubscription] = useState(0);
  const [activity, setActivity] = useState("");
  const selectedSessionId = useRef<string | undefined>(undefined);
  const lastSelectedSessionId = useRef<string | undefined>(undefined);
  const remoteSounds = useRemoteSounds(selectedSessionId, sessionReferences);
  const [announcements] = useState(() =>
    createConversationAnnouncements(() => {}, {
      onCompletion: setActivity,
      onFeedback: remoteSounds.feedback,
    }),
  );
  const [connection, setConnection] = useState<Connection>("connecting");
  const [streamError, setStreamError] = useState("");
  const { desktop, desktopError, setDesktopError } = useDesktopAvailability();
  const updates = useUpdateVersions(desktop === "available");
  const { observeBackend } = updates;
  const [historyError, setHistoryError] = useState("");
  // Recording this toast would retry the failed history write recursively.
  const { report: reportHistoryNotice, clear: clearHistoryNotice } = useDeferredErrorToast(false);
  const { notice: desktopNotice, error: desktopStatusError } = useDesktopStatus(
    desktop === "available",
  );
  const localNetwork = useLocalNetwork(
    desktop === "available" && !isRemoteMode() && connection === "connected",
  );
  const localNetworkError = localNetwork.error || localNetwork.status?.error;
  const [typingError, setTypingError] = useState("");
  const {
    connection: typingConnection,
    error: feedbackError,
    retry: retryFeedback,
  } = useDesktopFeedback(isRemoteMode() ? "unavailable" : desktop, selectedSessionId);
  const sessionControls = useRef<SessionControls>(null);
  const settingsControl = useRef<{ open: (section?: "logging") => boolean }>(null);
  const hotkeysControl = useRef<{ open: () => boolean }>(null);
  const providerControl = useRef<{ open: (provider?: string) => boolean }>(null);
  const savingSendKey = useRef(false);

  const reportTyping = useCallback((message: string) => {
    setTypingError(message);
    toastForeground(message, "error");
  }, []);

  useEffect(() => onHistoryError(setHistoryError), []);
  useEffect(() => {
    if (desktopError) toastForeground(desktopError, "error");
  }, [desktopError]);
  useEffect(() => {
    clearHistoryNotice();
    if (historyError) reportHistoryNotice(historyError);
  }, [historyError, reportHistoryNotice, clearHistoryNotice]);

  const session = conversation?.session;
  const sessionFile = session?.sessionFile && sessionPathKey(session.sessionFile);
  const discovered = useMemo(() => {
    if (discovery?.type !== "session-discovery" || !sessionFile) return;
    for (const directory of discovery.directories) {
      const match = directory.sessions.find((item) => sessionPathKey(item.path) === sessionFile);
      if (match) return match;
    }
  }, [discovery, sessionFile]);
  const firstPart = messages
    .find((message) => message.role === "user")
    ?.parts.find((part) => part.type === "text");
  const firstMessage = firstPart?.type === "text" ? firstPart.text : undefined;
  const label =
    discovered?.name ||
    (discovered?.messageCount ? discovered.firstMessage : firstMessage) ||
    "New session";
  const title = session
    ? `${label}${session.extensionUI?.title ? ` — ${session.extensionUI.title}` : ""} — Goldfinch`
    : "Goldfinch";
  useEffect(() => {
    document.title = title;
  }, [title]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const shortcut = preventShortcutDefault(event);
      if (
        shortcut?.kind === "focus" &&
        !event.repeat &&
        !document.getElementById("conversation-title")
      )
        announceForeground("The session tree is unavailable or empty.");
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, []);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (
        event.key.toLowerCase() !== "x" ||
        !event.ctrlKey ||
        !event.altKey ||
        event.shiftKey ||
        event.metaKey ||
        event.repeat ||
        event.isComposing ||
        event.keyCode === 229 ||
        event.defaultPrevented ||
        !document.hasFocus()
      )
        return;
      event.preventDefault();
      setDesktopError("");
      void desktopAction("quit").catch((error: unknown) =>
        setDesktopError(
          error instanceof Error
            ? error.message
            : typeof error === "string" && error
              ? error
              : "Cannot quit.",
        ),
      );
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [setDesktopError]);

  useEffect(() => {
    if (!activity) return;
    const timer = setTimeout(() => setActivity(""), 5000);
    return () => clearTimeout(timer);
  }, [activity]);

  useEffect(() => {
    let transcript: TranscriptState | null = null;
    let valid = true;
    let disconnected = false;
    let lastStreamError = "";
    let pending: ReturnType<typeof setTimeout> | undefined;
    function cancelPending() {
      clearTimeout(pending);
      pending = undefined;
    }
    function invalidate(message: string) {
      if (valid) toastForeground(`Transcript unavailable: ${message}`, "error");
      cancelPending();
      valid = false;
      transcript = null;
      selectedSessionId.current = undefined;
      announcements.disconnect();
      setMessages([]);
      setTranscriptError(message);
    }
    function showMessages() {
      cancelPending();
      try {
        const next = transcript ? transcriptMessages(transcript) : [];
        setMessages((previous) => keepUnchanged(previous, next));
        return true;
      } catch (error) {
        invalidate(error instanceof Error ? error.message : "Invalid transcript.");
        return false;
      }
    }
    const unsubscribe = subscribeFoundation(
      (next) => {
        announcements.setFeedback(next.settings.feedback);
        observeBackend(next.appVersion);
        setState(next);
        lastStreamError = "";
        setStreamError("");
      },
      (next) => {
        if (next === "reconnecting" && !disconnected) {
          disconnected = true;
          announceForeground("Connection lost. Reconnecting.");
        } else if (next === "connected" && disconnected) {
          disconnected = false;
          announceForeground("Connection restored.");
        }
        if (next !== "connected") {
          selectedSessionId.current = undefined;
          announcements.disconnect();
        }
        if (
          next !== "connected" &&
          transcript &&
          (transcript.tools || transcript.thinkingIndex !== undefined)
        ) {
          transcript = { ...transcript, tools: undefined, thinkingIndex: undefined };
          showMessages();
        }
        setConnection(next);
      },
      (message) => {
        if (message !== lastStreamError) toastForeground(message, "error");
        lastStreamError = message;
        setStreamError(message);
      },
      (event) => {
        if (event.type === "conversation-state") {
          sessionReferences.setConversation(event);
          selectedSessionId.current = event.session?.sessionId;
          lastSelectedSessionId.current = event.session?.sessionId;
          if (event.session?.sessionId !== transcript?.sessionId) setActivity("");
          setConversation(event);
        }
        if (
          event.type === "conversation-event" &&
          event.sessionId === transcript?.sessionId &&
          event.event.type === "agent_start"
        )
          setActivity("");
        if (event.type === "conversation-notice") {
          if (event.level === "error") {
            const label = sessionReferences.capture(event.sessionId);
            const contextual = () => `${event.message} Session: ${label()}`;
            reportNotice(
              event.sessionId === transcript?.sessionId ? event.message : contextual(),
              contextual,
              `${event.sessionId}\0${event.message}`,
            );
          } else if (event.sessionId === transcript?.sessionId)
            toastForeground(event.message, event.level);
        }
        announcements.receive(event);
        if (!valid && event.type !== "conversation-state") return;
        if (
          event.type === "conversation-context-usage" &&
          selectedSessionId.current === event.sessionId
        ) {
          setConversation((previous) =>
            previous?.session?.sessionId === event.sessionId
              ? {
                  ...previous,
                  session: { ...previous.session, contextUsage: event.contextUsage ?? undefined },
                }
              : previous,
          );
        }
        try {
          const next = updateTranscript(transcript, event);
          if (next !== transcript || event.type === "conversation-state") {
            transcript = next;
            // Streamed text arrives far faster than it can be read or redrawn.
            if (isStreamDelta(event)) pending ??= setTimeout(showMessages, 50);
            else if (!showMessages()) return;
          }
          if (event.type === "conversation-state") {
            valid = true;
            setTranscriptError("");
          }
        } catch (error) {
          invalidate(error instanceof Error ? error.message : "Invalid transcript.");
        }
      },
      () => invalidate("Received invalid conversation state."),
      (event) => {
        sessionReferences.setDiscovery(event);
        setDiscovery(event);
        setDiscoveryError("");
      },
      () => setDiscoveryError("Received invalid session discovery state."),
      () => lastSelectedSessionId.current,
    );
    return () => {
      cancelPending();
      unsubscribe();
    };
  }, [announcements, reportNotice, sessionReferences, subscription, observeBackend]);

  async function saveLogging(debug: boolean) {
    const previous = state?.settings.logging.debug;
    const result = await saveDebug(debug);
    setState((current) =>
      current && current.settings.logging.debug === previous
        ? {
            ...current,
            settings: { ...current.settings, logging: result.settings.logging },
          }
        : current,
    );
    return result.nativeLogLevel;
  }

  const saveSendKey = useCallback(
    async (
      sendKey: ComposerSendKey,
      busySend?: ComposerBusySend,
      questionPresentation?: QuestionPresentation,
    ) => {
      const previous = state?.settings.composer;
      const saved = questionPresentation
        ? await saveComposerSendKey(sendKey, busySend, questionPresentation)
        : busySend
          ? await saveComposerSendKey(sendKey, busySend)
          : await saveComposerSendKey(sendKey);
      setState((current) =>
        current &&
        current.settings.composer?.sendKey === previous?.sendKey &&
        current.settings.composer?.busySend === previous?.busySend &&
        current.settings.composer?.questionPresentation === previous?.questionPresentation
          ? { ...current, settings: { ...current.settings, composer: saved.composer } }
          : current,
      );
    },
    [state?.settings.composer],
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

  async function saveRoots(roots: string[]) {
    const previous = state?.settings.sessionRoots;
    const saved = await saveSessionRoots(roots);
    setState((current) =>
      current && current.settings.sessionRoots === previous
        ? { ...current, settings: { ...current.settings, sessionRoots: saved.sessionRoots } }
        : current,
    );
  }

  async function saveAccessibilitySection(action: AccessibilityAction) {
    const previous = state?.settings[action.kind];
    const saved = await saveAccessibility(action);
    setState((current) =>
      current && current.settings[action.kind] === previous
        ? { ...current, settings: { ...current.settings, [action.kind]: saved[action.kind] } }
        : current,
    );
  }

  async function saveAutomaticRefresh(enabled: boolean) {
    const previous = state?.settings.providers;
    const saved = await saveAutomaticCatalogRefresh(enabled);
    setState((current) =>
      current && current.settings.providers === previous
        ? { ...current, settings: { ...current.settings, providers: saved.providers } }
        : current,
    );
  }

  async function updateNavigation(action: NavigationAction) {
    const previous = state?.settings.navigation;
    const saved = await saveNavigation(action);
    if (!saved.navigation) throw new Error("Saved navigation preferences are missing.");
    setState((current) =>
      current && current.settings.navigation === previous
        ? { ...current, settings: { ...current.settings, navigation: saved.navigation } }
        : current,
    );
    return saved.navigation;
  }

  const status =
    conversation && connection !== "connected"
      ? ""
      : connection === "reconnecting"
        ? "Connection lost. Reconnecting."
        : connection === "connected" && state
          ? ""
          : "Connecting.";

  return (
    <SessionReferencesProvider references={sessionReferences}>
      <ForegroundLiveRegion scope="root" />
      <h1>{session ? label : "Goldfinch"}</h1>
      <NotificationArea connection={connection} conversation={conversation} discovery={discovery} />
      <LocalDraftRecovery />
      <Toolbar.Root aria-label="Main actions">
        <KeyboardShortcuts
          sendKey={state?.settings.composer?.sendKey ?? "enter"}
          controlRef={hotkeysControl}
          toolbar
        />
        <ProviderSetupDialog
          controlRef={providerControl}
          feedback={state?.settings.feedback}
          toolbar
        />
        <SettingsDialog
          settings={state?.settings}
          appVersion={state?.appVersion}
          available={Boolean(state) && connection === "connected"}
          sessionId={connection === "connected" ? session?.sessionId : undefined}
          sessionReady={connection === "connected" && session?.status === "ready"}
          desktopAvailable={desktop === "available"}
          localNetwork={desktop === "available" && !isRemoteMode() ? localNetwork : undefined}
          controlRef={settingsControl}
          actions={{
            automaticCatalogRefresh: saveAutomaticRefresh,
            accessibility: saveAccessibilitySection,
            composer: saveSendKey,
            storage: saveRoots,
            logging: saveLogging,
          }}
          openFile={desktopAction}
          toolbar
        />
        <UpdateMenu
          desktopAvailable={desktop === "available"}
          localBackend={hasDesktop() && !isRemoteMode()}
          available={Boolean(state) && connection === "connected"}
          backendVersion={state?.appVersion}
          desktopVersion={updates.version}
          desktopVersionError={updates.error}
          installUnavailableReason={
            isRemoteMode() ? "Select Local before installing a desktop update." : undefined
          }
        />
        <ConnectionDialog />
      </Toolbar.Root>
      {updates.browserReloadNeeded && <BrowserReloadNotice />}
      {status && <p>{status}</p>}
      <ForegroundSupportNotice nativeFeedback={desktop === "available" && !isRemoteMode()} />
      <RemoteSoundControl blocked={remoteSounds.blocked} enable={remoteSounds.enable} />
      {localNetwork.status?.active &&
        !desktopNotice.includes("Local network access is enabled.") && (
          <p>Local network access is enabled.</p>
        )}
      {localNetworkError &&
        !desktopNotice.includes(`Local network access error: ${localNetworkError}`) && (
          <p>Local network access error: {localNetworkError}</p>
        )}
      {desktopNotice && <p>{desktopNotice}</p>}
      {streamError && <p>{streamError}</p>}
      {transcriptError && (
        <div>
          <p>Transcript unavailable: {transcriptError}</p>
          <button
            type="button"
            onClick={() => {
              setConnection("connecting");
              setSubscription((current) => current + 1);
            }}
          >
            Reconnect transcript
          </button>
        </div>
      )}
      {conversation && (
        <ConversationView
          session={conversation.session}
          connected={connection === "connected"}
          messages={messages}
          sendKey={state?.settings.composer?.sendKey ?? "enter"}
          busySend={state?.settings.composer?.busySend ?? "steer"}
          questionPresentation={state?.settings.composer?.questionPresentation ?? "modal"}
          onQuestionDialogChange={setOpenQuestion}
          feedback={state?.settings.feedback}
          discovery={discovery}
          background={conversation.background}
          navigation={state?.settings.navigation}
          onNavigation={updateNavigation}
          reading={state?.settings.reading}
          focusStartupComposer={focusStartupComposer}
          onProviderSetup={() => providerControl.current?.open()}
          onSessionControl={(sessionId, control, argument, canPresent) => {
            if (sessionId !== selectedSessionId.current || !canPresent()) return false;
            if (control !== "model" && control !== "thinking") {
              if (control === "login") return providerControl.current?.open(argument) ?? false;
              if (argument) return Promise.reject(new Error(`/${control} takes no arguments.`));
              if (control === "quit") return modalOpen() ? false : desktopAction("quit");
              if (control === "settings") return settingsControl.current?.open() ?? false;
              if (control === "debug") return settingsControl.current?.open("logging") ?? false;
              if (control === "hotkeys") return hotkeysControl.current?.open() ?? false;
              if (control === "logout") return providerControl.current?.open() ?? false;
              return false;
            }
            return argument
              ? (sessionControls.current?.execute(sessionId, control, argument, canPresent) ??
                  false)
              : (sessionControls.current?.open(sessionId, control) ?? false);
          }}
        />
      )}
      <SessionStatus
        session={session ?? null}
        connected={connection === "connected"}
        feedback={state?.settings.feedback}
        typingConnection={typingConnection}
        reportTyping={reportTyping}
        remoteSoundPlayer={!hasDesktop() || isRemoteMode() ? remoteSounds.player : undefined}
        remoteSoundRevision={remoteSounds.revision}
        openQuestion={openQuestion}
      />
      <SessionModels
        controlRef={sessionControls}
        key={`${session?.sessionId ?? "none"}:${session?.status}:${connection === "connected"}`}
        session={session ?? null}
        connected={connection === "connected"}
      />
      {activity && <p>{activity}</p>}
      {conversation?.session?.diagnostics.map((diagnostic, index) => (
        <p key={index}>{diagnostic.message}</p>
      ))}
      <BackgroundDiagnostics sessions={conversation?.background} discovery={discovery} />
      {state && (
        <SessionDiscoveryWarnings
          discovery={discovery}
          streamError={discoveryError}
          connection={connection}
        />
      )}
      {desktopError && <p>{desktopError}</p>}
      {desktopStatusError && <p>{desktopStatusError}</p>}
      {isRemoteMode() && <p>Background speech for the remote backend is unavailable.</p>}
      {desktop === "available" && !isRemoteMode() && (
        <FeedbackConnectionStatus
          connected={Boolean(typingConnection)}
          error={feedbackError}
          onRetry={retryFeedback}
        />
      )}
      {historyError && <p>{historyError}</p>}
      {typingError && <p>{typingError}</p>}
    </SessionReferencesProvider>
  );
}

export default App;
