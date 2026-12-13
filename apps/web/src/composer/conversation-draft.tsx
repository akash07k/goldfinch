import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type {
  ComposerBusySend,
  ComposerSendKey,
  ConversationSelection,
  ConversationState,
} from "contracts";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { ComposerAutocomplete } from "./completion/composer-autocomplete";
import { ComposerActions } from "./composer-actions";
import { ComposerAttachments } from "./attachments/composer-attachments";
import { recallConversationQueues } from "../conversation/conversation";
import { announceForeground } from "../feedback/foreground-announcement";
import { toastForeground } from "../feedback/foreground-toast";
import { isQuitDraftPaused, subscribeQuitDraft } from "../platform/quit-draft";
import { QueueRecallRecovery } from "../conversation/queue-recall-recovery";
import { SessionHistoryDialog } from "../sessions/history/session-history-dialog";
import {
  useDeletionDraftPause,
  useDeletionDraftRegistration,
} from "../sessions/recovery/use-deletion-draft";
import { flushDeletionDraft } from "../sessions/recovery/deletion-draft";
import { useDraftShortcuts } from "./draft/use-draft-shortcuts";
import { useQueueRecalls } from "../conversation/use-queue-recalls";
import { useSessionHistory } from "../sessions/history/use-session-history";
import { useDraftCompletion } from "./completion/use-composer-completion";
import { useComposerAttachments } from "./attachments/use-composer-attachments";
import * as uploadSend from "./attachments/send-with-uploads";
import { useCompactionCommand } from "../conversation/use-compaction-command";
import { useDraftQuit, type PendingSend, type SendOutcome } from "./draft/use-draft-quit";
import { useLocalDraft } from "./draft/use-local-draft";
import { useRestoreRecall } from "./draft/use-restore-recall";
import { useDeferredErrorToast } from "../feedback/use-deferred-error-toast";
import { useUncertainSend } from "./draft/use-uncertain-send";
import {
  desktopSessionCommand,
  immediateSessionControl,
  type SessionControlHandler,
} from "../platform/desktop-commands";
import { useExtensionEditor } from "../extensions/use-extension-editor";
import { ExtensionEditorStatus } from "../extensions/extension-editor-status";
import { ExtensionWidgets } from "../extensions/extension-widgets";
import { useSessionReferences } from "../sessions/session-references";

type Session = ConversationState["session"];
export function ConversationDraft({
  selection,
  active,
  editable: canEdit,
  session,
  connected,
  sendKey,
  busySend = "steer",
  switching: sessionSwitching,
  registerSwitchDraft,
  isSwitchPaused: isSessionSwitchPaused,
  historyRequest,
  onSessionControl,
  editorSession,
}: {
  selection: ConversationSelection;
  active: boolean;
  editable: boolean;
  session: Session;
  connected: boolean;
  sendKey: ComposerSendKey;
  busySend?: ComposerBusySend;
  switching: boolean;
  registerSwitchDraft: (
    flush: () => Promise<void>,
    sessionFile: string,
    active: boolean,
    settle: () => Promise<void>,
  ) => () => void;
  isSwitchPaused: () => boolean;
  historyRequest?: { sessionId: string; key: number };
  onSessionControl?: SessionControlHandler;
  editorSession?: Pick<NonNullable<Session>, "sessionId" | "editorActions">;
}) {
  const deletionDraft = useDeletionDraftPause(isSessionSwitchPaused);
  const switching = sessionSwitching || deletionDraft.paused;
  const isSwitchPaused = deletionDraft.isPaused;
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const stoppingRef = useRef(false);
  const updateStopping = useCallback((value: boolean) => {
    stoppingRef.current = value;
    setStopping(value);
  }, []);
  const [sendError, setSendError] = useState("");
  const [acceptedMessage, setAcceptedMessage] = useState("");
  const [recalling, setRecalling] = useState(false);
  const [recallError, setRecallError] = useState("");
  const editor = useRef<HTMLTextAreaElement>(null);
  const latest = useRef("");
  const revision = useRef(0);
  const localDraft = useLocalDraft(selection, editor, latest, revision);
  const { text, setText, writer, status, recovery, reconciling } = localDraft;
  const requested = useRef(false);
  const recallRequested = useRef(false);
  const sendFinished = useRef<PendingSend>(undefined);
  const mounted = useRef(true);
  const activeRef = useRef(active);
  const references = useSessionReferences();
  const { report: reportSendError } = useDeferredErrorToast();
  const { report: reportDraftError, clear: clearDraftError } = useDeferredErrorToast();
  const attachmentChanged = useCallback(() => {
    revision.current++;
  }, []);
  const attachments = useComposerAttachments({
    cwd: selection.cwd,
    active: activeRef,
    onChange: attachmentChanged,
  });
  const {
    snapshot: attachmentSnapshot,
    clear: clearAttachments,
    isPending: attachmentsPending,
    waitForPending: waitForAttachments,
    pick: chooseFiles,
  } = attachments;
  const quitPaused = useSyncExternalStore(subscribeQuitDraft, isQuitDraftPaused, isQuitDraftPaused);
  const {
    uncertainSend,
    setUncertainSend,
    recovery: uncertainRecovery,
  } = useUncertainSend(
    editor,
    active && connected && !!session && !switching && !quitPaused && !sending,
    () => setSendError(""),
    sending,
  );
  const editable = canEdit && !reconciling;
  const compaction = useCompactionCommand({
    latestRef: latest,
    revisionRef: revision,
    mounted,
    active: activeRef,
    writer,
    setText,
    setSendError,
  });
  const completion = useDraftCompletion({
    editor,
    latestRef: latest,
    revisionRef: revision,
    text,
    setText,
    writer,
    sessionId: session?.sessionId,
    enabled:
      active && editable && connected && !switching && !quitPaused && session?.status === "ready",
  });
  const extensionEditor = useExtensionEditor({
    sessionId: editorSession?.sessionId ?? session?.sessionId,
    actions: editorSession?.editorActions ?? session?.editorActions,
    active,
    connected,
    paused: quitPaused || switching || reconciling,
    canApply: () => !isQuitDraftPaused() && !isSwitchPaused() && !writer.isPaused(),
    editorRef: editor,
    latestRef: latest,
    revisionRef: revision,
    text,
    setText,
    writer,
  });
  const acceptCompletion = completion.accept;
  const composingCompletion = completion.isComposing;
  const restoreRecall = useRestoreRecall({
    pendingSend: sendFinished,
    uncertainSend,
    writer,
    latestRef: latest,
    revisionRef: revision,
    setText,
    active: activeRef,
    cwd: selection.cwd,
  });
  const recalls = useQueueRecalls(
    session,
    quitPaused || switching || !connected || reconciling,
    restoreRecall,
    writer.flush,
  );
  const history = useSessionHistory({
    session,
    active,
    editable,
    connected,
    switching,
    isSwitchPaused,
    readDraft: () => ({
      text: latest.current,
      revision: revision.current,
      attachments: attachmentSnapshot().map((item) => item.label),
    }),
    replaceDraft: (draft) => {
      latest.current = draft;
      revision.current++;
      setText(draft);
      writer.update(draft);
      clearAttachments();
    },
    waitForReceipt: recalls.waitForReceipt,
  });
  const deletionChecks = useRef({ history, recalls, session });
  useLayoutEffect(() => {
    deletionChecks.current = { history, recalls, session };
  });
  const settleDeletion = useCallback(async () => {
    const checkPending = () => {
      compaction.assertResolved();
      const { history, recalls, session } = deletionChecks.current;
      if (history.isBusy()) throw new Error("Wait for history navigation to finish.");
      if (
        recallRequested.current ||
        recalls.isSettling() ||
        recalls.review.length ||
        session?.recalls?.length
      )
        throw new Error("Resolve the session's recalled messages before deleting it.");
    };
    checkPending();
    const outcome = await sendFinished.current?.result;
    if (outcome === "uncertain" || uncertainSend.current)
      throw new Error("The previous send needs review. Check the conversation before deleting.");
    await waitForAttachments();
    await flushDeletionDraft(writer.flush);
    checkPending();
    return { text: latest.current, attachments: attachmentSnapshot().map((item) => item.label) };
  }, [attachmentSnapshot, compaction, uncertainSend, waitForAttachments, writer]);
  useDeletionDraftRegistration(
    selection.sessionFile,
    deletionDraft.pause,
    settleDeletion,
    localDraft,
  );
  const openHistory = history.show;
  const showHistory = useCallback(() => {
    if (attachmentsPending()) {
      announceForeground("Wait for attachments to finish before opening history.");
      return false;
    }
    return openHistory();
  }, [attachmentsPending, openHistory]);
  const handledHistory = useRef<number>(undefined);
  useEffect(() => {
    if (
      !active ||
      !editable ||
      switching ||
      !historyRequest ||
      historyRequest.sessionId !== session?.sessionId ||
      handledHistory.current === historyRequest.key
    )
      return;
    handledHistory.current = historyRequest.key;
    showHistory();
  }, [active, editable, historyRequest, showHistory, session?.sessionId, switching]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useLayoutEffect(() => {
    activeRef.current = active && !switching;
  }, [active, switching]);
  useEffect(() => {
    if (status.status === "failed") {
      const location = activeRef.current ? "" : ` in ${selection.cwd}`;
      clearDraftError();
      reportDraftError(
        `Draft not saved${location}: ${status.message}`,
        `Draft not saved in session ${selection.sessionFile}: ${status.message}`,
      );
    } else if (status.status === "saved") clearDraftError();
  }, [clearDraftError, reportDraftError, selection.cwd, selection.sessionFile, status]);
  const settleForReplacement = useDraftQuit({
    pendingSend: sendFinished,
    uncertainSend,
    waitForAttachments,
    attachmentSnapshot,
    writer,
    cwd: selection.cwd,
    sessionFile: selection.sessionFile,
  });
  useLayoutEffect(() => {
    return registerSwitchDraft(
      () => writer.flush(),
      selection.sessionFile,
      active,
      settleForReplacement,
    );
  }, [active, registerSwitchDraft, selection.sessionFile, settleForReplacement, writer]);

  const recall = useCallback(async () => {
    if (recallRequested.current) return;
    if (
      !active ||
      !editable ||
      !connected ||
      !session ||
      session.status !== "ready" ||
      isQuitDraftPaused() ||
      isSwitchPaused()
    ) {
      announceForeground("Queue recall is unavailable.");
      return;
    }
    recallRequested.current = true;
    setRecalling(true);
    setRecallError("");
    try {
      const count = await recallConversationQueues(session.sessionId);
      if (count === 0 && activeRef.current) announceForeground("No queued messages to recall.");
    } catch (failure) {
      const message = `${
        failure instanceof Error ? failure.message : "Cannot recall queued messages."
      } Check the queue and draft before retrying.`;
      if (!mounted.current) return;
      setRecallError(message);
      toastForeground(`Cannot recall: ${message}`, "error");
    } finally {
      recallRequested.current = false;
      if (mounted.current) setRecalling(false);
    }
  }, [active, connected, editable, isSwitchPaused, session]);

  const canSend = session ? (session.canSend ?? session.idle) : false;
  const available =
    !quitPaused &&
    !switching &&
    editable &&
    connected &&
    session?.status === "ready" &&
    canSend &&
    !session.inputs.length;
  const shortcutDescription = `${sendKey === "enter" ? "Enter" : "Ctrl+Enter"} sends, or accepts the highlighted suggestion.`;
  let unavailableDescription = "";
  if (!connected) unavailableDescription = "Disconnected. Your draft is kept.";
  else if (!editable || !session || session.status !== "ready")
    unavailableDescription = "Sending is unavailable. Your draft is kept.";
  else if (!canSend || session.inputs.length)
    unavailableDescription = "The conversation is busy. Your draft is kept.";

  const send = useCallback(
    async (mode: "steer" | "followUp" = session && !session.idle ? busySend : "steer") => {
      const message = latest.current;
      const selectedAttachments = attachmentSnapshot();
      const clearText = () => {
        latest.current = "";
        revision.current++;
        setText("");
        writer.update("");
      };
      if (requested.current || isQuitDraftPaused() || isSwitchPaused()) return;
      if (stoppingRef.current) {
        announceForeground("Wait for stopping to finish.");
        return;
      }
      if (attachmentsPending()) {
        announceForeground("Wait for attachments to finish.");
        return;
      }
      if (!message.trim() && !selectedAttachments.length) {
        announceForeground("Nothing to send.");
        return;
      }
      if (message.trim() === "/tree") {
        if (showHistory()) clearText();
        return;
      }
      if (!available || !session) {
        announceForeground(unavailableDescription);
        return;
      }
      const sessionLabel = references.capture(session.sessionId);
      const command = desktopSessionCommand(message);
      const control = command?.control;
      const argument = command?.argument;
      if (control === "compact") {
        compaction.start(session.sessionId, message, argument);
        return;
      }
      const sentRevision = revision.current;
      const canClearSentDraft = () =>
        mounted.current && !writer.isPaused() && revision.current === sentRevision;
      const canPresent = () =>
        mounted.current &&
        activeRef.current &&
        (revision.current === sentRevision ||
          (["fork", "clone", "clear", "hand-off"].includes(control ?? "") &&
            revision.current === sentRevision + 1 &&
            latest.current === "")) &&
        !isQuitDraftPaused() &&
        !isSwitchPaused();
      if (control && !argument && immediateSessionControl(control)) {
        if (!onSessionControl?.(session.sessionId, control, undefined, canPresent)) {
          const message = "Session controls are unavailable. Your draft is kept.";
          setSendError(message);
          toastForeground(message, "error");
          return;
        }
        clearText();
        setSendError("");
        return;
      }
      requested.current = true;
      let finishSend!: (outcome: SendOutcome) => void;
      sendFinished.current = {
        sessionId: session.sessionId,
        stopOnQuit: !control,
        result: new Promise<SendOutcome>((resolve) => {
          finishSend = resolve;
        }),
      };
      let outcome: SendOutcome = "uncertain";
      let acceptedAfterDisconnect = false;
      setSending(true);
      setSendError("");
      editor.current?.focus();
      try {
        if (control) {
          const action = onSessionControl?.(session.sessionId, control, argument, canPresent);
          if (!action) throw new Error("Session controls are unavailable.");
          if ((await action) === "canceled") {
            outcome = "rejected";
            return;
          }
        } else {
          await uploadSend.sendWithUploads(
            {
              sessionId: session.sessionId,
              text: message,
              ...(mode === "followUp" ? { mode } : {}),
            },
            selectedAttachments.map((item) => item.attachment),
          );
        }
        outcome = "accepted";
        if (canClearSentDraft()) clearText();
        if (!control && mounted.current)
          clearAttachments(new Set(selectedAttachments.map((item) => item.id)));
      } catch (failure) {
        acceptedAfterDisconnect = failure instanceof uploadSend.AcceptedSendError;
        if (control || uploadSend.sendWasRejected(failure)) {
          outcome = "rejected";
        }
        if (mounted.current) {
          const detail = failure instanceof Error ? failure.message : "Cannot send the message.";
          const message =
            outcome === "uncertain" && !(failure instanceof uploadSend.AcceptedSendError)
              ? `${detail} Send admission is uncertain; check the conversation before retrying.`
              : detail;
          setAcceptedMessage(acceptedAfterDisconnect ? message : "");
          setSendError(message);
          const label = acceptedAfterDisconnect ? "Send accepted" : "Cannot send";
          reportSendError(
            `${label}${activeRef.current ? "" : ` in session ${sessionLabel()}`}: ${message}`,
            () => `${label} in session ${sessionLabel()}: ${message}`,
            `${session.sessionId}\0${label}\0${message}`,
          );
        }
      } finally {
        requested.current = false;
        if (mounted.current) setSending(false);
        if (outcome === "uncertain" && mounted.current)
          setUncertainSend(true, acceptedAfterDisconnect);
        sendFinished.current = undefined;
        finishSend(outcome);
      }
    },
    [
      available,
      busySend,
      clearAttachments,
      attachmentsPending,
      attachmentSnapshot,
      showHistory,
      compaction,
      isSwitchPaused,
      onSessionControl,
      reportSendError,
      references,
      session,
      setText,
      unavailableDescription,
      writer,
      setUncertainSend,
    ],
  );

  const pickAttachments = useCallback(() => {
    if (!active || !editable || isQuitDraftPaused() || isSwitchPaused()) {
      announceForeground("File selection is unavailable.");
      return;
    }
    chooseFiles();
  }, [active, chooseFiles, editable, isSwitchPaused]);

  useDraftShortcuts({
    active,
    editor,
    recall,
    showHistory,
    editLatest: () => {
      if (attachmentsPending())
        announceForeground("Wait for attachments to finish before editing history.");
      else void history.editLatest();
    },
    composingCompletion,
    acceptCompletion,
    pickAttachments,
    send,
  });

  if (!active) return null;
  return (
    <ExtensionWidgets widgets={session?.extensionUI?.widgets}>
      <Field>
        <FieldLabel htmlFor="conversation-draft">Message</FieldLabel>
        <ComposerAutocomplete
          editor={editor}
          text={text}
          readOnly={!editable || quitPaused || switching}
          sendKey={sendKey}
          completion={completion}
          onChange={(event) => {
            if (isQuitDraftPaused() || isSwitchPaused()) {
              event.currentTarget.value = latest.current;
              return;
            }
            const draft = event.currentTarget.value;
            latest.current = draft;
            revision.current++;
            setText(draft);
            writer.update(draft);
            extensionEditor.rememberSelection();
          }}
          onSelectionChange={extensionEditor.rememberSelection}
          onPaste={(event) => {
            if (!editable || isQuitDraftPaused() || isSwitchPaused()) return;
            const files = Array.from(event.clipboardData.files);
            if (files.length || Array.from(event.clipboardData.types).includes("Files"))
              attachments.paste(files);
          }}
          onSend={() => void send()}
        />
        <FieldDescription id="conversation-draft-description">
          {quitPaused ? "Saving draft before quitting." : shortcutDescription}
        </FieldDescription>
        <ExtensionEditorStatus control={extensionEditor} />
        {unavailableDescription && <p>{unavailableDescription}</p>}
        {completion.error && <p>Cannot load suggestions: {completion.error}</p>}
        {completion.warning && <p>{completion.warning}</p>}
      </Field>
      <ComposerAttachments
        attachments={attachments}
        disabled={!editable || quitPaused || switching}
        onPick={pickAttachments}
        editor={editor}
      />
      <ComposerActions
        available={Boolean(available)}
        sending={sending}
        attachmentsBusy={attachments.busy}
        hasContent={Boolean(text.trim() || attachments.items.length)}
        session={session}
        connected={connected}
        stopping={stopping}
        onStoppingChange={updateStopping}
        sendKey={sendKey}
        send={send}
      />
      {sendError && <p>{`${sendError === acceptedMessage ? "" : "Cannot send: "}${sendError}`}</p>}
      {uncertainRecovery}
      {recovery}
      {compaction.recovery}
      {session?.queues &&
        (session.queues.steering.length > 0 || session.queues.followUp.length > 0) && (
          <Button
            type="button"
            disabled={recalling || !connected || !editable || quitPaused || switching}
            aria-keyshortcuts="Alt+Q"
            onClick={() => void recall()}
          >
            {recalling ? "Recalling..." : "Recall queued messages"}
          </Button>
        )}
      {recallError && <p>Cannot recall: {recallError}</p>}
      <QueueRecallRecovery
        recalls={recalls}
        disabled={quitPaused || switching || !connected || reconciling}
        retrySave={() => writer.retry()}
      />
      <SessionHistoryDialog
        {...history}
        onClose={history.close}
        onSelect={history.select}
        onCancelSummary={() => void history.cancelSummary()}
        onSetLabel={history.setLabel}
        onConfirm={history.answer}
      />
    </ExtensionWidgets>
  );
}
