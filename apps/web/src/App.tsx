import { useCallback, useEffect, useRef, useState } from "react";
import {
  createConversationAnnouncements,
  samePiProfile,
  type AccessibilityAction,
  type PiProfile,
  type ComposerSendKey,
  type ComposerBusySend,
  type ConversationState,
  type FoundationStateEvent,
  type NavigationAction,
  type QuestionPresentation,
  type ComposerEditLatestKey,
  type SessionDiscovery,
} from "contracts";
import {
  saveComposerSendKey,
  saveDebug,
  saveNavigation,
  subscribeFoundation,
  type Connection,
} from "./platform/foundation";
import {
  ConversationView,
  type ConversationNavigationControl,
} from "./conversation/conversation-view";
import { ApplicationMenu } from "./application-menu";
import { desktopAction, hasDesktop } from "./platform/platform";
import { useDesktopStatus } from "./platform/use-desktop-status";
import { DesktopWarnings } from "./platform/desktop-warnings";
import { useDesktopAvailability } from "./platform/use-desktop-availability";
import { useQuitShortcut } from "./platform/use-quit-shortcut";
import { captureRequestOwner, isRemoteMode } from "./platform/http";
import type { TranscriptMessage } from "./transcript/data/transcript-messages";
import { createTranscriptFeed } from "./transcript/data/transcript-feed";
import { announceForeground } from "./feedback/foreground-announcement";
import { ForegroundLiveRegion, ForegroundSupportNotice } from "./feedback/foreground-live-region";
import { onHistoryError } from "./feedback/foreground-history";
import { toastForeground } from "./feedback/foreground-toast";
import { BackgroundDiagnostics } from "./feedback/background-diagnostics";
import { useDeferredErrorToast } from "./feedback/use-deferred-error-toast";
import { useDeferredToast } from "./feedback/use-deferred-toast";
import { FeedbackConnectionStatus } from "./feedback/feedback-connection-status";
import { useDesktopFeedback } from "./feedback/use-desktop-feedback";
import { useRemoteSounds } from "./feedback/use-remote-sounds";
import { useDesktopMute, useFeedbackMute } from "./feedback/use-feedback-mute";
import { useFeedbackMuteShortcuts } from "./feedback/use-feedback-mute-shortcuts";
import { RemoteSoundControl } from "./feedback/remote-sound-control";
import { saveSessionRoots } from "./sessions/navigation/session-discovery";
import { SessionDiscoveryWarnings } from "./sessions/navigation/session-discovery-warnings";
import { modalOpen, useGlobalShortcuts } from "./sessions/session-shortcuts";
import { KeyboardShortcuts } from "./keyboard-shortcuts";
import { useSessionTitle } from "./use-session-title";
import { SessionStatus } from "./sessions/presentation/session-status";
import { SessionModels, type SessionControls } from "./sessions/models/session-models";
import { SettingsDialog } from "./settings/settings-dialog";
import { BrowserReloadNotice } from "./settings/updates/browser-reload-notice";
import { useUpdateVersions } from "./settings/updates/use-update-versions";
import { ConnectionDialog } from "./settings/connection/connection-dialog";
import { ProviderSetupDialog } from "./settings/providers/provider-setup-dialog";
import {
  saveAccessibility,
  saveAutomaticCatalogRefresh,
  savePiProfile,
} from "./settings/settings-api";
import { useStartupComposerFocus } from "./use-startup-composer-focus";
import { useKeepFocusOnDisconnect } from "./use-keep-focus-on-disconnect";
import { useLocalNetwork } from "./settings/local-network/use-local-network";
import { LocalDraftRecovery } from "./composer/draft/local-draft-recovery";
import { useTranscriptReconnect } from "./conversation/use-transcript-reconnect";
import { NotificationArea } from "./notifications/notification-area";
import { createSessionReferences } from "./sessions/session-references";
import { SessionReferencesProvider } from "./sessions/session-references-provider";

function App() {
  const [sessionReferences] = useState(createSessionReferences);
  const [openQuestion, setOpenQuestion] = useState<{ sessionId: string; id: string } | null>(null);
  const { report: reportNotice } = useDeferredErrorToast();
  const { report: reportWarning } = useDeferredToast("warning");
  const focusStartupComposer = useStartupComposerFocus();
  const [state, setState] = useState<FoundationStateEvent>();
  const mute = useFeedbackMute(state?.settings.feedback, Boolean(state));
  const [discovery, setDiscovery] = useState<SessionDiscovery>();
  // The last successful discovery, so a failed refresh keeps the session list.
  const [sessionList, setSessionList] = useState<SessionDiscovery>();
  const [discoveryError, setDiscoveryError] = useState("");
  const [conversation, setConversation] = useState<ConversationState>();
  const [sessionNavigationTarget, setSessionNavigationTarget] = useState<HTMLLIElement | null>(
    null,
  );
  const [messages, setMessages] = useState<TranscriptMessage[]>([]);
  const [transcriptError, setTranscriptError] = useState("");
  const [subscription, setSubscription] = useState(0);
  const startReconnect = useTranscriptReconnect(transcriptError);
  const [activity, setActivity] = useState("");
  const selectedSessionId = useRef<string | undefined>(undefined);
  const lastSelectedSessionId = useRef<string | undefined>(undefined);
  const remoteSounds = useRemoteSounds(
    selectedSessionId,
    sessionReferences,
    mute.soundMuted,
    mute.progressSpeechMuted,
  );
  const [announcements] = useState(() =>
    createConversationAnnouncements(() => {}, {
      onCompletion: setActivity,
      onFeedback: remoteSounds.feedback,
    }),
  );
  const [connection, setConnection] = useState<Connection>("connecting");
  const [streamError, setStreamError] = useState("");
  useKeepFocusOnDisconnect(connection === "connected");
  const { desktop, desktopError, setDesktopError } = useDesktopAvailability();
  useQuitShortcut(setDesktopError);
  const updates = useUpdateVersions(desktop === "available");
  const { observeBackend } = updates;
  const [historyError, setHistoryError] = useState("");
  // Recording this toast would retry the failed history write recursively.
  const { report: reportHistoryNotice, clear: clearHistoryNotice } = useDeferredErrorToast(false);
  const { warnings: desktopWarnings, error: desktopStatusError } = useDesktopStatus(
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
  } = useDesktopFeedback(
    isRemoteMode() ? "unavailable" : desktop,
    selectedSessionId,
    mute.currentProgress,
  );
  const muteSyncError = useDesktopMute(
    typingConnection,
    Boolean(state),
    mute.soundMuted,
    mute.progressSpeechMuted,
    reportNotice,
    mute.currentProgress,
    mute.synchronizeProgress,
  );
  useFeedbackMuteShortcuts(mute);
  const sessionControls = useRef<SessionControls>(null);
  const settingsControl = useRef<{ open: (section?: "logging") => boolean }>(null);
  const hotkeysControl = useRef<{ open: () => boolean }>(null);
  const providerControl = useRef<{ open: (provider?: string) => boolean }>(null);
  const connectionControl = useRef<{ open: () => boolean }>(null);
  const navigationControl = useRef<ConversationNavigationControl>(null);
  const [showSessionPaths, setShowSessionPaths] = useState(false);
  const [conversationEmpty, setConversationEmpty] = useState(false);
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
  const activeSession = conversationEmpty ? null : session;
  useGlobalShortcuts(Boolean(activeSession));
  const label = useSessionTitle(activeSession, sessionList, messages);

  useEffect(() => {
    if (!activity) return;
    const timer = setTimeout(() => setActivity(""), 5000);
    return () => clearTimeout(timer);
  }, [activity]);

  useEffect(() => {
    let valid = true;
    let disconnected = false;
    let lastStreamError = "";
    const fail = (error: unknown) =>
      invalidate(error instanceof Error ? error.message : "Invalid transcript.");
    const feed = createTranscriptFeed(setMessages, fail);
    function invalidate(message: string) {
      if (valid) toastForeground(`Transcript unavailable: ${message}`, "error");
      valid = false;
      feed.clear();
      selectedSessionId.current = undefined;
      announcements.disconnect();
      setMessages([]);
      setTranscriptError(message);
    }
    const unsubscribe = subscribeFoundation(
      (next) => {
        announcements.setFeedback(next.settings.feedback);
        observeBackend(next.appVersion);
        setState(next);
        lastStreamError = "";
        setStreamError("");
      },
      (next, reason) => {
        if (next === "reconnecting" && !disconnected) {
          disconnected = true;
          // A reason is also shown as a Toast, which speaks for the loss.
          if (!reason) announceForeground("Connection lost. Reconnecting.");
        } else if (next === "connected" && disconnected) {
          disconnected = false;
          announceForeground("Connection restored.");
        }
        if (next !== "connected") {
          selectedSessionId.current = undefined;
          announcements.disconnect();
          feed.stopActivity();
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
          if (event.session?.sessionId !== feed.sessionId()) setActivity("");
          setConversation(event);
        }
        if (
          event.type === "conversation-event" &&
          event.sessionId === feed.sessionId() &&
          event.event.type === "agent_start"
        )
          setActivity("");
        if (event.type === "conversation-event" && event.sessionId === feed.sessionId()) {
          if (event.event.type === "compaction_start") announceForeground("Compacting.");
          if (event.event.type === "auto_retry_start") {
            const { attempt, maxAttempts } = event.event as Record<string, unknown>;
            announceForeground(
              `Retrying response, attempt ${String(attempt)} of ${String(maxAttempts)}.`,
            );
          }
        }
        if (event.type === "conversation-notice") {
          if (event.level !== "info") {
            const label = sessionReferences.capture(event.sessionId);
            const contextual = () => `${event.message} Session: ${label()}`;
            const report = event.level === "error" ? reportNotice : reportWarning;
            report(
              event.sessionId === feed.sessionId() ? event.message : contextual(),
              contextual,
              `${event.sessionId}\0${event.message}`,
            );
          } else if (event.sessionId === feed.sessionId()) toastForeground(event.message, "info");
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
          if (!feed.apply(event)) return;
          if (event.type === "conversation-state") {
            valid = true;
            setTranscriptError("");
          }
        } catch (error) {
          fail(error);
        }
      },
      () => invalidate("Received invalid conversation state."),
      (event) => {
        if (event.type === "session-discovery") {
          sessionReferences.setDiscovery(event);
          setSessionList(event);
        }
        setDiscovery(event);
        setDiscoveryError("");
      },
      () => setDiscoveryError("Received invalid session discovery state."),
      () => lastSelectedSessionId.current,
    );
    return () => {
      feed.cancel();
      unsubscribe();
    };
  }, [announcements, reportNotice, reportWarning, sessionReferences, subscription, observeBackend]);

  async function saveLogging(debug: boolean, fullPayload: boolean) {
    const previous = state?.settings.logging;
    const result = await saveDebug(debug, fullPayload);
    setState((current) =>
      current &&
      current.settings.logging.debug === previous?.debug &&
      (current.settings.logging.fullPayload ?? false) === (previous?.fullPayload ?? false)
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
    if (action.kind === "feedback") mute.reconcile(state?.settings.feedback, saved.feedback);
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

  async function saveProfile(profile: PiProfile) {
    const ownsRequest = captureRequestOwner();
    const previous = state?.settings.piProfile;
    const saved = await savePiProfile(profile);
    if (!ownsRequest()) throw new Error("The backend changed while saving the Pi profile.");
    if (!samePiProfile(saved.choice, profile))
      throw new Error("The Pi profile changed while saving. Review the current selection.");
    setState((current) =>
      current && current.settings.piProfile === previous
        ? { ...current, settings: { ...current.settings, piProfile: saved.choice } }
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
      <h1>{activeSession ? label : "Goldfinch"}</h1>
      <nav aria-label="Application navigation">
        <ul>
          <li>
            <NotificationArea
              connection={connection}
              conversation={conversation}
              discovery={sessionList}
            />
          </li>
          <li>
            <ApplicationMenu
              state={state}
              conversation={conversation}
              conversationEmpty={conversationEmpty}
              sessionList={sessionList}
              connection={connection}
              desktop={desktop}
              updates={updates}
              showPaths={showSessionPaths}
              setShowPaths={setShowSessionPaths}
              navigation={navigationControl}
              providers={providerControl}
              settings={settingsControl}
              connections={connectionControl}
              shortcuts={hotkeysControl}
              mute={mute}
              setDesktopError={setDesktopError}
            />
          </li>
          {conversation && <li ref={setSessionNavigationTarget} />}
        </ul>
      </nav>
      <LocalDraftRecovery />
      <>
        <KeyboardShortcuts
          sendKey={state?.settings.composer?.sendKey ?? "enter"}
          editLatestKey={state?.settings.composer?.editLatestKey}
          controlRef={hotkeysControl}
          hideTrigger
        />
        <ProviderSetupDialog
          controlRef={providerControl}
          feedback={state?.settings.feedback}
          hideTrigger
        />
        <SettingsDialog
          settings={state?.settings}
          appVersion={state?.appVersion}
          available={Boolean(state) && connection === "connected"}
          sessionId={connection === "connected" ? activeSession?.sessionId : undefined}
          sessionReady={connection === "connected" && activeSession?.status === "ready"}
          desktopAvailable={desktop === "available"}
          localNetwork={desktop === "available" && !isRemoteMode() ? localNetwork : undefined}
          controlRef={settingsControl}
          actions={{
            automaticCatalogRefresh: saveAutomaticRefresh,
            profile: saveProfile,
            accessibility: saveAccessibilitySection,
            composer: saveSendKey,
            storage: saveRoots,
            logging: saveLogging,
          }}
          openFile={desktopAction}
          hideTrigger
        />
        <ConnectionDialog controlRef={connectionControl} hideTrigger />
      </>
      {updates.browserReloadNeeded && <BrowserReloadNotice />}
      {status && <p>{status}</p>}
      <ForegroundSupportNotice nativeFeedback={desktop === "available" && !isRemoteMode()} />
      <RemoteSoundControl blocked={remoteSounds.blocked} enable={remoteSounds.enable} />
      {localNetwork.status?.active &&
        !desktopWarnings.some((warning) =>
          warning.includes("Local network access is enabled."),
        ) && <p>Local network access is enabled.</p>}
      {localNetworkError &&
        !desktopWarnings.some((warning) =>
          warning.includes(`Local network access error: ${localNetworkError}`),
        ) && <p>Local network access error: {localNetworkError}</p>}
      <DesktopWarnings warnings={desktopWarnings} />
      {streamError && <p>{streamError}</p>}
      {transcriptError && (
        <div>
          <p>Transcript unavailable: {transcriptError}</p>
          <button
            type="button"
            onClick={(event) => {
              startReconnect(event.currentTarget);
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
          connecting={connection === "connecting"}
          messages={messages}
          sendKey={state?.settings.composer?.sendKey ?? "enter"}
          busySend={state?.settings.composer?.busySend ?? "steer"}
          editLatestKey={state?.settings.composer?.editLatestKey}
          questionPresentation={state?.settings.composer?.questionPresentation ?? "modal"}
          questionContextExpanded={state?.settings.composer?.questionContextExpanded ?? true}
          onQuestionDialogChange={setOpenQuestion}
          navigationControlRef={navigationControl}
          sessionNavigationTarget={sessionNavigationTarget}
          showSessionPaths={showSessionPaths}
          onShowSessionPathsChange={setShowSessionPaths}
          onEmptyChange={setConversationEmpty}
          feedback={state?.settings.feedback}
          discovery={sessionList}
          background={conversation.background}
          navigation={state?.settings.navigation}
          onNavigation={updateNavigation}
          reading={state?.settings.reading}
          focusStartupComposer={focusStartupComposer}
          onProviderSetup={() => providerControl.current?.open()}
          onSessionControl={(sessionId, control, argument, canPresent) => {
            if (conversationEmpty || sessionId !== selectedSessionId.current || !canPresent())
              return false;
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
        session={activeSession ?? null}
        connected={connection === "connected"}
        feedback={state?.settings.feedback}
        typingConnection={typingConnection}
        reportTyping={reportTyping}
        remoteSoundPlayer={!hasDesktop() || isRemoteMode() ? remoteSounds.player : undefined}
        remoteSoundRevision={remoteSounds.revision}
        soundMuted={mute.soundMuted}
        progressSpeechMuted={mute.progressSpeechMuted}
        openQuestion={openQuestion}
      />
      <SessionModels
        controlRef={sessionControls}
        key={activeSession?.sessionId ?? "none"}
        session={activeSession ?? null}
        connected={connection === "connected"}
      />
      {activity && <p>{activity}</p>}
      {activeSession?.diagnostics.map((diagnostic, index) => (
        <p key={index}>{diagnostic.message}</p>
      ))}
      <BackgroundDiagnostics sessions={conversation?.background} discovery={sessionList} />
      {state && (
        <SessionDiscoveryWarnings
          discovery={discovery}
          streamError={discoveryError}
          connection={connection}
        />
      )}
      {desktopError && <p>{desktopError}</p>}
      {desktopStatusError && <p>{desktopStatusError}</p>}
      {isRemoteMode() && (
        <p>
          {hasDesktop()
            ? "Background speech for the remote backend is unavailable."
            : "Background speech is unavailable in this browser."}
        </p>
      )}
      {desktop === "available" && !isRemoteMode() && (
        <FeedbackConnectionStatus
          connected={Boolean(typingConnection)}
          error={feedbackError || muteSyncError}
          onRetry={retryFeedback}
        />
      )}
      {historyError && <p>{historyError}</p>}
      {typingError && <p>{typingError}</p>}
    </SessionReferencesProvider>
  );
}

export default App;
