import {
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type Ref,
} from "react";
import { Toolbar } from "@base-ui/react/toolbar";
import type { Settings } from "contracts";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { NativeSelect } from "@/components/ui/native-select";
import { toastForeground } from "../feedback/foreground-toast";
import { isQuitDraftPaused, registerQuitDraft, subscribeQuitDraft } from "../platform/quit-draft";
import { useBrowserLeaveWarning } from "../platform/use-browser-leave-warning";
import { SessionStorageEditor } from "./storage/session-storage-editor";
import { modalOpen } from "../sessions/session-shortcuts";
import { FeedbackFields } from "./feedback/feedback-fields";
import { ReadingFields } from "./reading/reading-fields";
import { loadSoundThemes } from "./settings-api";
import { ProviderSettings } from "./providers/provider-settings";
import { PiSettingsDialog } from "./pi/pi-settings-dialog";
import { PiProfileFields } from "./pi/pi-profile-fields";
import { McpManagerDialog } from "./mcp/mcp-manager-dialog";
import { PackageManagerDialog } from "./packages/package-manager-dialog";
import { SystemPromptDialog } from "./system-prompts/system-prompt-dialog";
import { useSettingsDraft, type SettingsActions, type SettingsSection } from "./use-settings-draft";
import { isRemoteMode } from "../platform/http";
import { LocalNetworkSettings } from "./local-network/local-network-settings";
import type { useLocalNetwork } from "./local-network/use-local-network";
import { useConfirmationFocus } from "./use-confirmation-focus";

export function SettingsDialog({
  settings,
  appVersion,
  available,
  desktopAvailable,
  sessionId,
  sessionReady,
  actions,
  openFile,
  controlRef,
  toolbar = false,
  localNetwork,
  hideTrigger = false,
}: {
  settings: Settings | undefined;
  appVersion?: string;
  available: boolean;
  desktopAvailable: boolean;
  sessionId?: string;
  sessionReady?: boolean;
  actions: SettingsActions;
  openFile: (action: "open-logs" | "open-settings") => Promise<void>;
  controlRef?: Ref<{ open: (section?: "logging") => boolean }>;
  toolbar?: boolean;
  hideTrigger?: boolean;
  localNetwork?: ReturnType<typeof useLocalNetwork>;
}) {
  const [open, setOpen] = useState(false);
  const [focusSection, setFocusSection] = useState<"logging">();
  const [confirming, setConfirming] = useState(false);
  const [themes, setThemes] = useState<string[]>();
  const [themeError, setThemeError] = useState("");
  const [fileError, setFileError] = useState("");
  const confirmationTitle = useId();
  const confirmationDescription = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const loggingHeading = useRef<HTMLHeadingElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef<HTMLElement>(null);
  const settingsContent = useRef<HTMLDivElement>(null);
  const confirmationFocus = useConfirmationFocus(confirming, open, closeButton);
  const draft = useSettingsDraft(settings, available, actions);
  const quitPaused = useSyncExternalStore(subscribeQuitDraft, isQuitDraftPaused, isQuitDraftPaused);
  const draftStatus = useRef({ dirty: false, saving: false, picking: false, networkSaving: false });
  const disabled = !available || draft.saving || draft.picking || quitPaused;

  useBrowserLeaveWarning(
    open &&
      (draft.dirty.length > 0 || draft.saving || draft.picking || Boolean(localNetwork?.saving)),
  );

  useLayoutEffect(() => {
    draftStatus.current = {
      dirty: draft.dirty.length > 0,
      saving: draft.saving,
      picking: draft.picking,
      networkSaving: localNetwork?.saving ?? false,
    };
  }, [draft.dirty.length, draft.saving, draft.picking, localNetwork?.saving]);

  useLayoutEffect(() => {
    if (!open) return;
    const check = async () => {
      if (
        draftStatus.current.saving ||
        draftStatus.current.picking ||
        draftStatus.current.networkSaving
      )
        throw new Error("Wait for the Settings operation to finish before quitting.");
      if (draftStatus.current.dirty)
        throw new Error("Save or discard unsaved settings before quitting.");
    };
    return registerQuitDraft({ prepare: check, settle: check });
  }, [open]);

  useLayoutEffect(() => {
    for (const section of draft.invalidAttempt) {
      const field = settingsContent.current?.querySelector<HTMLElement>(
        `[data-settings-validation="${section}"] [aria-invalid="true"]`,
      );
      if (field) {
        field.focus();
        break;
      }
    }
  }, [draft.invalidAttempt]);

  useImperativeHandle(controlRef, () => ({
    open(section) {
      if (modalOpen() || isQuitDraftPaused()) return false;
      returnFocus.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : trigger.current;
      setFocusSection(section);
      setOpen(true);
      return true;
    },
  }));

  useEffect(() => {
    if (!available) return;
    let active = true;
    void loadSoundThemes().then(
      (result) => {
        if (active) {
          setThemes(result);
          setThemeError("");
        }
      },
      (error: unknown) => {
        if (active) {
          const message = error instanceof Error ? error.message : "Cannot discover sound themes.";
          setThemes(undefined);
          setThemeError(message);
          toastForeground(`Sound themes: ${message}`, "error");
        }
      },
    );
    return () => {
      active = false;
    };
  }, [available]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        event.repeat ||
        event.isComposing ||
        event.keyCode === 229 ||
        !event.ctrlKey ||
        event.shiftKey ||
        event.altKey ||
        event.metaKey ||
        (event.key !== "," && event.code !== "Comma") ||
        modalOpen() ||
        isQuitDraftPaused()
      )
        return;
      event.preventDefault();
      returnFocus.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : trigger.current;
      setFocusSection(undefined);
      setOpen(true);
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, []);

  function close() {
    if (draft.saving || draft.picking || localNetwork?.saving || quitPaused) return;
    if (draft.dirty.length) setConfirming(true);
    else {
      draft.discard();
      setOpen(false);
    }
  }

  async function openDesktopFile(action: "open-logs" | "open-settings") {
    setFileError("");
    try {
      await openFile(action);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Desktop action failed.";
      setFileError(message);
      toastForeground(message, "error");
    }
  }

  function saveButton(section: SettingsSection) {
    const unavailable = disabled || !draft.dirty.includes(section);
    return (
      <Button
        type="button"
        disabled={unavailable}
        tabIndex={unavailable ? -1 : undefined}
        onClick={() => void draft.save([section])}
      >
        {`Save ${draft.labels[section].toLowerCase()}`}
      </Button>
    );
  }

  return (
    <>
      {!hideTrigger && (
        <Button
          render={toolbar ? <Toolbar.Button /> : undefined}
          ref={trigger}
          type="button"
          disabled={quitPaused}
          aria-keyshortcuts="Control+,"
          onClick={() => {
            returnFocus.current = trigger.current;
            setFocusSection(undefined);
            setOpen(true);
          }}
        >
          Settings
        </Button>
      )}
      {!open && themeError && <p>Sound themes: {themeError}</p>}
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!next) {
            if (confirming) setConfirming(false);
            else close();
          }
        }}
      >
        <DialogContent
          initialFocus={focusSection === "logging" ? loggingHeading : title}
          finalFocus={() =>
            returnFocus.current?.isConnected ? returnFocus.current : trigger.current
          }
          showCloseButton={false}
          className="max-h-[calc(100vh-2rem)] overflow-y-auto"
          onFocusCapture={confirmationFocus.onFocusCapture}
        >
          <DialogHeader>
            <DialogTitle id={confirmationTitle} ref={title} tabIndex={-1}>
              {confirming ? "Discard unsaved settings?" : "Settings"}
            </DialogTitle>
            <DialogDescription id={confirmationDescription}>
              {confirming
                ? "Unsaved changes will be lost."
                : "Change settings by section, or save all your changes."}
            </DialogDescription>
          </DialogHeader>
          {confirming ? (
            <DialogFooter>
              <Button
                ref={confirmationFocus.safe}
                type="button"
                aria-keyshortcuts="Alt+C"
                aria-describedby={`${confirmationTitle} ${confirmationDescription}`}
                disabled={quitPaused}
                onClick={() => setConfirming(false)}
              >
                Keep editing
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={quitPaused}
                onClick={() => {
                  draft.discard();
                  setConfirming(false);
                  setOpen(false);
                }}
              >
                Discard changes
              </Button>
            </DialogFooter>
          ) : null}
          <div
            ref={settingsContent}
            hidden={confirming}
            className={confirming ? "hidden" : "grid gap-4"}
          >
            {!available && <p>Reconnect before saving settings.</p>}
            {draft.failure && (
              <p>
                {draft.failure}
                {draft.dirty.length > 0 &&
                  ` Unsaved: ${draft.dirty.map((section) => draft.labels[section]).join(", ")}.`}
              </p>
            )}
            {draft.warning && <p>{draft.warning}</p>}
            <section aria-labelledby="provider-settings-heading">
              <h2 id="provider-settings-heading">Providers</h2>
              <ProviderSettings
                feedback={settings?.feedback}
                sessionId={sessionId}
                available={available && !quitPaused}
                desktopAvailable={desktopAvailable}
                automaticCatalogRefresh={settings?.providers?.automaticCatalogRefresh ?? true}
                saveAutomaticCatalogRefresh={settings ? actions.automaticCatalogRefresh : undefined}
              />
            </section>
            <section aria-labelledby="pi-settings-heading">
              <h2 id="pi-settings-heading">Pi settings</h2>
              <PiProfileFields
                value={draft.profile}
                saved={settings?.piProfile}
                onChange={draft.setProfile}
                available={!disabled && Boolean(actions.profile)}
                active={open && !confirming}
              />
              {saveButton("profile")}
              <PiSettingsDialog
                sessionId={sessionId}
                available={available && !quitPaused}
                desktopAvailable={desktopAvailable}
              />
            </section>
            <section aria-labelledby="mcp-settings-heading">
              <h2 id="mcp-settings-heading">MCP servers</h2>
              <McpManagerDialog
                sessionId={sessionId}
                available={available && !quitPaused}
                desktopAvailable={desktopAvailable}
              />
            </section>
            <section aria-labelledby="package-settings-heading">
              <h2 id="package-settings-heading">Pi packages</h2>
              <PackageManagerDialog
                sessionId={sessionId}
                available={available && !quitPaused}
                desktopAvailable={desktopAvailable}
              />
            </section>
            <section aria-labelledby="prompt-settings-heading">
              <h2 id="prompt-settings-heading">System prompts</h2>
              <SystemPromptDialog
                sessionId={sessionId}
                sessionReady={sessionReady}
                available={available && !quitPaused}
              />
            </section>
            <section aria-labelledby="reading-settings-heading" data-settings-validation="reading">
              <h2 id="reading-settings-heading">Reading and navigation</h2>
              <p>
                Defaults: relative time, 50-word previews, word count on, 50 messages, nested
                headings, 500 ms.
              </p>
              <ReadingFields
                value={draft.reading}
                onChange={draft.setReading}
                errors={draft.readingErrors}
                disabled={disabled}
              />
              {saveButton("reading")}
            </section>
            <section
              aria-labelledby="feedback-settings-heading"
              data-settings-validation="feedback"
            >
              <h2 id="feedback-settings-heading">Speech and sound</h2>
              <p>
                Defaults: speech and sound on, except tool speech; periodic status every 5 seconds
                with mixed working messages, timed input countdown on with warnings at 60 and 10
                seconds, generation sound on and starting every 2 seconds, sound first, and the
                Finch theme.
              </p>
              {themeError && <p>Sound themes: {themeError}</p>}
              <FeedbackFields
                value={draft.feedback}
                onChange={draft.setFeedback}
                errors={draft.feedbackErrors}
                themes={themes}
                disabled={disabled}
                active={open && !confirming}
              />
              {saveButton("feedback")}
            </section>
            <section aria-labelledby="composer-settings-heading">
              <h2 id="composer-settings-heading">Composer</h2>
              <FieldGroup>
                <Field>
                  <FieldLabel htmlFor="settings-question-presentation">
                    Question presentation
                  </FieldLabel>
                  <NativeSelect
                    id="settings-question-presentation"
                    className="w-full rounded-md border border-input bg-transparent px-3 py-2 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
                    value={draft.questionPresentation}
                    disabled={disabled}
                    aria-describedby="settings-question-presentation-description"
                    onChange={(event) => {
                      const next = event.currentTarget.value;
                      if (next === "modal" || next === "inline")
                        draft.setQuestionPresentation(next);
                    }}
                  >
                    <option value="modal">Dialog</option>
                    <option value="inline">Inline in conversation</option>
                  </NativeSelect>
                  <FieldDescription id="settings-question-presentation-description">
                    Choose how questions are displayed. Default: Dialog.
                  </FieldDescription>
                </Field>
                <Field>
                  <FieldLabel htmlFor="settings-question-context">
                    Question context default
                  </FieldLabel>
                  <NativeSelect
                    id="settings-question-context"
                    className="w-full rounded-md border border-input bg-transparent px-3 py-2 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
                    value={draft.questionContextExpanded ? "expanded" : "collapsed"}
                    disabled={disabled}
                    aria-describedby="settings-question-context-description"
                    onChange={(event) =>
                      draft.setQuestionContextExpanded(event.currentTarget.value === "expanded")
                    }
                  >
                    <option value="expanded">Expanded</option>
                    <option value="collapsed">Collapsed</option>
                  </NativeSelect>
                  <FieldDescription id="settings-question-context-description">
                    Choose how extra question context starts. Default: Expanded.
                  </FieldDescription>
                </Field>
                <Field>
                  <FieldLabel htmlFor="settings-send-key">Send shortcut</FieldLabel>
                  <NativeSelect
                    id="settings-send-key"
                    className="w-full rounded-md border border-input bg-transparent px-3 py-2 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
                    value={draft.composer}
                    disabled={disabled}
                    aria-describedby="settings-send-key-description"
                    onChange={(event) => {
                      const next = event.currentTarget.value;
                      if (next === "enter" || next === "ctrl-enter") draft.setComposer(next);
                    }}
                  >
                    <option value="enter">Enter sends; Shift+Enter inserts a newline</option>
                    <option value="ctrl-enter">Ctrl+Enter sends; Enter inserts a newline</option>
                  </NativeSelect>
                  <FieldDescription id="settings-send-key-description">
                    The saved shortcut applies to the message composer. Default: Enter sends.
                  </FieldDescription>
                </Field>
                <Field>
                  <FieldLabel htmlFor="settings-busy-send">Default send while busy</FieldLabel>
                  <NativeSelect
                    id="settings-busy-send"
                    className="w-full rounded-md border border-input bg-transparent px-3 py-2 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
                    value={draft.busySend}
                    disabled={disabled}
                    aria-describedby="settings-busy-send-description"
                    onChange={(event) => {
                      const next = event.currentTarget.value;
                      if (next === "steer" || next === "followUp") draft.setBusySend(next);
                    }}
                  >
                    <option value="steer">Steer</option>
                    <option value="followUp">Follow-up</option>
                  </NativeSelect>
                  <FieldDescription id="settings-busy-send-description">
                    Used by Send while a response is active. Default: Steer.
                  </FieldDescription>
                </Field>
                <Field>
                  <FieldLabel htmlFor="settings-edit-latest-key">
                    Edit latest message shortcut
                  </FieldLabel>
                  <NativeSelect
                    id="settings-edit-latest-key"
                    className="w-full rounded-md border border-input bg-transparent px-3 py-2 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
                    value={draft.editLatestKey}
                    disabled={disabled}
                    aria-describedby="settings-edit-latest-key-description"
                    onChange={(event) => {
                      const next = event.currentTarget.value;
                      if (next === "alt-up" || next === "ctrl-up") draft.setEditLatestKey(next);
                    }}
                  >
                    <option value="alt-up">Alt+Up</option>
                    <option value="ctrl-up">Ctrl+Up, only when the editor is empty</option>
                  </NativeSelect>
                  <FieldDescription id="settings-edit-latest-key-description">
                    Recalls your latest message into the editor. Default: Alt+Up.
                  </FieldDescription>
                </Field>
              </FieldGroup>
              {saveButton("composer")}
            </section>
            <section aria-labelledby="storage-settings-heading" data-settings-validation="storage">
              <h2 id="storage-settings-heading">Session storage</h2>
              <SessionStorageEditor
                value={draft.storage}
                error={draft.storageError}
                onChange={draft.setStorage}
                disabled={!available || draft.saving || quitPaused}
                onPickingChange={draft.setPicking}
              />
              {saveButton("storage")}
            </section>
            {desktopAvailable && isRemoteMode() && (
              <section aria-labelledby="remote-network-heading">
                <h2 id="remote-network-heading">Local network access</h2>
                <p>Switch to Local to change its network access.</p>
              </section>
            )}
            {localNetwork && (
              <LocalNetworkSettings {...localNetwork} disabled={!available || quitPaused} />
            )}
            <section aria-labelledby="logging-settings-heading">
              <h2 id="logging-settings-heading" ref={loggingHeading} tabIndex={-1}>
                Logging and files
              </h2>
              {appVersion && <p>Connected backend version {appVersion}</p>}
              <FieldGroup>
                <Field orientation="horizontal">
                  <input
                    id="settings-debug"
                    type="checkbox"
                    aria-describedby="settings-debug-note"
                    checked={draft.logging}
                    disabled={disabled}
                    onChange={(event) => draft.setLogging(event.currentTarget.checked)}
                  />
                  <FieldLabel htmlFor="settings-debug">Enable debug logging</FieldLabel>
                </Field>
                <Field orientation="horizontal">
                  <input
                    id="settings-full-payload"
                    type="checkbox"
                    aria-describedby="settings-full-payload-note"
                    checked={draft.fullPayload}
                    disabled={disabled || !draft.logging}
                    onChange={(event) => draft.setFullPayload(event.currentTarget.checked)}
                  />
                  <FieldLabel htmlFor="settings-full-payload">
                    Log full conversation event payloads
                  </FieldLabel>
                </Field>
              </FieldGroup>
              <p id="settings-debug-note">Debug logging is off by default.</p>
              <p id="settings-full-payload-note">
                Off by default. These local logs may contain conversation text, tool input and
                output, errors, credentials, and paths. Review them before sharing. Logs rotate and
                older entries are discarded.
              </p>
              {saveButton("logging")}
              <Button
                type="button"
                variant="outline"
                disabled={!desktopAvailable || isRemoteMode()}
                onClick={() => void openDesktopFile("open-logs")}
              >
                Open logs
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={!desktopAvailable || isRemoteMode()}
                onClick={() => void openDesktopFile("open-settings")}
              >
                Open settings file
              </Button>
              {isRemoteMode() ? (
                <p>Open the backend's logs and settings on the backend machine.</p>
              ) : (
                !desktopAvailable && <p>Desktop actions are unavailable.</p>
              )}
              {fileError && <p>{fileError}</p>}
            </section>
            <DialogFooter>
              <Button
                ref={closeButton}
                type="button"
                variant="outline"
                disabled={draft.saving || draft.picking || localNetwork?.saving || quitPaused}
                onClick={close}
              >
                Close
              </Button>
              <Button
                type="button"
                aria-keyshortcuts="Alt+S"
                disabled={disabled || !draft.dirty.length}
                tabIndex={disabled || !draft.dirty.length ? -1 : undefined}
                onClick={() => void draft.save(draft.dirty)}
              >
                {draft.saving ? "Saving..." : "Save all"}
              </Button>
            </DialogFooter>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
