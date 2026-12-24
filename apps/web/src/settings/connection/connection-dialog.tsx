import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Toolbar } from "@base-ui/react/toolbar";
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
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { pressOnEnter } from "../../action-shortcuts";
import { announceForeground } from "../../feedback/foreground-announcement";
import { toastForeground } from "../../feedback/foreground-toast";
import {
  loadConnectionSettings,
  saveConnectionSettings,
  type ConnectionSettings,
  type ConnectionTarget,
} from "../../platform/connection/connection-settings";
import { switchConnection } from "../../platform/connection/switch-connection";
import { activeBrowserBackend, isRemoteMode } from "../../platform/http";
import { hasDesktop } from "../../platform/platform";
import { modalOpen } from "../../sessions/session-shortcuts";
import {
  isQuitDraftPaused,
  registerQuitDraft,
  startBackendSwitch,
  subscribeQuitDraft,
  type AttachmentDraft,
} from "../../platform/quit-draft";
import { providerSelectClass } from "../providers/provider-interaction";
import { useRetryFocus } from "../use-retry-focus";
import { ProxySignIn } from "./proxy-sign-in";

type SwitchWarning = { attachments: AttachmentDraft[]; unsavedDrafts: string[] };
type Transition = ReturnType<typeof startBackendSwitch>;

function currentFallback(client: "desktop" | "browser"): ConnectionTarget {
  if (client === "browser")
    return { mode: "remote", endpoint: activeBrowserBackend() ?? window.location.origin };
  if (!isRemoteMode()) return { mode: "local" };
  const endpoint = new URLSearchParams(window.location.search).get("backend");
  if (!endpoint) throw new Error("The current backend address is unavailable.");
  return { mode: "remote", endpoint };
}

function targetValue(target: ConnectionTarget) {
  return target.mode === "local" ? "local" : target.endpoint;
}

function isAddressError(message: string) {
  return (
    (message.startsWith("Enter ") && message !== "Enter a connection name.") ||
    message === "Each saved backend address must be unique."
  );
}

export function ConnectionDialog() {
  const client = hasDesktop() ? "desktop" : "browser";
  const [open, setOpen] = useState(false);
  const [settings, setSettings] = useState<ConnectionSettings>();
  const [fallback, setFallback] = useState<ConnectionTarget>();
  const [selected, setSelected] = useState("");
  const [editing, setEditing] = useState<"add" | "edit">();
  const [name, setName] = useState("");
  const [endpoint, setEndpoint] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [warning, setWarning] = useState<SwitchWarning>();
  const [discard, setDiscard] = useState<"close" | "editing">();
  const [removing, setRemoving] = useState(false);
  const [resetPending, setResetPending] = useState(false);
  const transition = useRef<Transition>(undefined);
  const trigger = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef<HTMLElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const addressInput = useRef<HTMLInputElement>(null);
  const saveButton = useRef<HTMLButtonElement>(null);
  const selection = useRef<HTMLSelectElement>(null);
  const wasEditing = useRef(false);
  const wasWarning = useRef(false);
  // The confirmation replaces the dialog body, so the opener is found again by id.
  const returnTo = useRef("");
  const keepFocus = useRetryFocus(() => selection.current);
  const quitPaused = useSyncExternalStore(subscribeQuitDraft, isQuitDraftPaused, isQuitDraftPaused);
  const titleId = useId();
  const descriptionId = useId();
  const detailsId = useId();
  const entry = settings?.connections.find((connection) => connection.endpoint === selected);
  const dirty =
    editing === "add"
      ? Boolean(name || endpoint)
      : editing === "edit" && (name !== entry?.name || endpoint !== entry.endpoint);

  useLayoutEffect(() => {
    if (!open || !dirty) return;
    const check = async () => {
      throw new Error("Save or discard the connection changes before quitting or switching.");
    };
    return registerQuitDraft({ prepare: check, settle: check });
  }, [open, dirty]);
  useLayoutEffect(() => {
    if (busy) announceForeground("Switching backend. Please wait.");
  }, [busy]);
  useLayoutEffect(() => {
    if (warning || discard || removing) {
      if (removing) returnTo.current = "connection-remove";
      cancel.current?.focus();
    } else if (wasWarning.current && document.getElementById(returnTo.current)) {
      document.getElementById(returnTo.current)?.focus();
      returnTo.current = "";
    } else if (editing) {
      nameInput.current?.focus();
    } else if (wasEditing.current || wasWarning.current) {
      selection.current?.focus();
    }
    wasEditing.current = Boolean(editing);
    wasWarning.current = Boolean(warning || discard || removing);
  }, [warning, discard, removing, editing]);
  useLayoutEffect(
    () => () => {
      transition.current?.cancel();
    },
    [],
  );

  const show = useCallback(() => {
    setFallback(undefined);
    try {
      const current = currentFallback(client);
      setFallback(current);
      const saved = loadConnectionSettings(client, current);
      setSettings(saved);
      setSelected(targetValue(current));
      setError("");
    } catch (failure) {
      setSettings(undefined);
      setError(failure instanceof Error ? failure.message : String(failure));
    }
    setOpen(true);
  }, [client]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.keyCode === 229 ||
        !event.altKey ||
        !event.shiftKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.key.toLowerCase() !== "o" ||
        modalOpen()
      )
        return;
      event.preventDefault();
      if (event.repeat) return;
      returnFocus.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : trigger.current;
      show();
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [show]);

  function cancelSwitch() {
    transition.current?.cancel();
    transition.current = undefined;
    setWarning(undefined);
  }

  function close(opener = document.activeElement?.id ?? "") {
    if (busy) return;
    if (warning) return cancelSwitch();
    if (quitPaused) return;
    if (discard) return setDiscard(undefined);
    if (removing) return setRemoving(false);
    if (dirty) return confirmDiscard("close", opener);
    setEditing(undefined);
    setOpen(false);
  }

  function confirmDiscard(kind: "close" | "editing", opener: string) {
    returnTo.current = opener;
    setDiscard(kind);
  }

  function stopEditing(opener: string) {
    if (dirty) return confirmDiscard("editing", opener);
    setEditing(undefined);
    setError("");
  }

  function report(failure: unknown) {
    const message = failure instanceof Error ? failure.message : String(failure);
    setError(message);
    toastForeground(message, "error");
  }

  function reset() {
    if (!fallback) return;
    try {
      const saved = saveConnectionSettings(client, { target: fallback, connections: [] });
      setSettings(saved);
      setSelected(targetValue(saved.target));
      setResetPending(true);
      setError("");
      announceForeground("Saved connections reset. Reconnect to apply them.");
    } catch (failure) {
      report(failure);
    }
  }

  function save() {
    if (!settings || !editing) return;
    try {
      if (!name.trim()) {
        nameInput.current?.focus();
        throw new Error("Enter a connection name.");
      }
      const others = settings.connections.filter(
        (connection) => editing !== "edit" || connection.endpoint !== selected,
      );
      const saved = saveConnectionSettings(client, {
        ...settings,
        connections: [...others, { name, endpoint }],
      });
      setSettings(saved);
      const added = saved.connections[saved.connections.length - 1];
      if (!added) throw new Error("The saved connection is unavailable.");
      setSelected(added.endpoint);
      setEditing(undefined);
      setError("");
      announceForeground("Connection saved.");
    } catch (failure) {
      if (failure instanceof Error && isAddressError(failure.message))
        addressInput.current?.focus();
      report(failure);
    }
  }

  function remove() {
    setRemoving(false);
    if (!settings) return;
    try {
      const saved = saveConnectionSettings(client, {
        ...settings,
        connections: settings.connections.filter((connection) => connection.endpoint !== selected),
      });
      setSettings(saved);
      setSelected(targetValue(fallback ?? saved.target));
      setError("");
      announceForeground("Connection removed.");
    } catch (failure) {
      report(failure);
    }
  }

  async function finishSwitch(discardUnsaved: boolean) {
    const active = transition.current;
    if (!active || !settings || !fallback) return;
    setBusy(true);
    try {
      await active.settle(discardUnsaved);
      const target: ConnectionTarget =
        selected === "local" ? { mode: "local" } : { mode: "remote", endpoint: selected };
      await switchConnection(client, fallback, settings, target);
    } catch (failure) {
      active.cancel();
      transition.current = undefined;
      setWarning(undefined);
      setBusy(false);
      report(failure);
    }
  }

  async function beginSwitch() {
    setBusy(true);
    try {
      const active = startBackendSwitch();
      transition.current = active;
      const result = await active.prepare();
      if (result.attachments.length || result.unsavedDrafts.length) {
        setWarning(result);
        setBusy(false);
      } else {
        await finishSwitch(false);
      }
    } catch (failure) {
      transition.current?.cancel();
      transition.current = undefined;
      setBusy(false);
      report(failure);
    }
  }

  const current = fallback && targetValue(fallback);
  const currentEntry = settings?.connections.find((connection) => connection.endpoint === current);
  const browserOrigin = client === "browser" ? window.location.origin : undefined;
  const currentMissing =
    current && current !== "local" && current !== browserOrigin && !currentEntry;

  return (
    <>
      <Button
        render={<Toolbar.Button />}
        ref={trigger}
        type="button"
        variant="outline"
        aria-keyshortcuts="Alt+Shift+O"
        onClick={() => {
          returnFocus.current = trigger.current;
          show();
        }}
      >
        Connections
      </Button>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!next) close();
        }}
      >
        <DialogContent initialFocus={title} finalFocus={returnFocus} showCloseButton={false}>
          <DialogHeader>
            <DialogTitle
              id={titleId}
              ref={title}
              tabIndex={-1}
              aria-describedby={!settings && error ? "connection-error" : undefined}
            >
              {discard
                ? "Discard connection changes?"
                : removing
                  ? "Remove connection?"
                  : warning
                    ? "Switch backend?"
                    : "Connections"}
            </DialogTitle>
            <DialogDescription id={descriptionId}>
              {discard
                ? "Your unsaved connection changes will be lost."
                : removing
                  ? `${entry?.name} will be removed from your saved backends.`
                  : warning
                    ? "Review what will be left behind before switching."
                    : "Manage saved backends and select the one to use."}
            </DialogDescription>
          </DialogHeader>
          {discard || removing ? (
            <DialogFooter>
              <Button
                ref={cancel}
                type="button"
                aria-keyshortcuts="Alt+C"
                aria-describedby={`${titleId} ${descriptionId}`}
                onClick={() => {
                  setDiscard(undefined);
                  setRemoving(false);
                }}
              >
                {discard ? "Keep editing" : "Keep connection"}
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  returnTo.current = "";
                  if (removing) return remove();
                  setDiscard(undefined);
                  setEditing(undefined);
                  setError("");
                  if (discard === "close") setOpen(false);
                }}
              >
                {discard ? "Discard changes" : "Remove connection"}
              </Button>
            </DialogFooter>
          ) : warning ? (
            <>
              <div id={detailsId} className="grid gap-4">
                {warning.unsavedDrafts.map((message, index) => (
                  <p key={index}>Draft not saved: {message}</p>
                ))}
                {warning.attachments.map((item) => (
                  <p key={`${item.cwd}:${item.sessionFile}`}>
                    {item.count} unsent {item.count === 1 ? "attachment" : "attachments"} in{" "}
                    {item.sessionFile}.
                  </p>
                ))}
              </div>
              <DialogFooter>
                <Button
                  ref={cancel}
                  type="button"
                  aria-keyshortcuts="Alt+C"
                  aria-describedby={`${titleId} ${descriptionId} ${detailsId}`}
                  disabled={busy}
                  onClick={cancelSwitch}
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  aria-keyshortcuts={warning.unsavedDrafts.length ? undefined : "Alt+S"}
                  disabled={busy}
                  onClick={() => void finishSwitch(warning.unsavedDrafts.length > 0)}
                >
                  {warning.unsavedDrafts.length ? "Discard unsaved drafts and switch" : "Switch"}
                </Button>
              </DialogFooter>
            </>
          ) : (
            <>
              {busy && <p>Switching backend. Please wait.</p>}
              {resetPending && <p>Saved connections reset. Reconnect to apply them.</p>}
              {error && <p id="connection-error">{error}</p>}
              {!settings && fallback && (
                <Button
                  type="button"
                  onClick={(event) => {
                    keepFocus(event.currentTarget);
                    reset();
                  }}
                >
                  Reset saved connections
                </Button>
              )}
              {settings && (
                <>
                  <p>
                    Current connection:{" "}
                    {current === "local"
                      ? "Local"
                      : currentEntry
                        ? currentEntry.name
                        : current === browserOrigin
                          ? "This server"
                          : current}
                    .
                  </p>
                  {client === "desktop" && fallback?.mode === "remote" && (
                    <ProxySignIn disabled={busy || quitPaused || Boolean(editing)} />
                  )}
                  <FieldGroup>
                    <Field>
                      <FieldLabel htmlFor="connection-selection">Backend</FieldLabel>
                      <NativeSelect
                        ref={selection}
                        id="connection-selection"
                        className={providerSelectClass}
                        value={selected}
                        disabled={busy || quitPaused || Boolean(editing)}
                        onChange={(event) => setSelected(event.currentTarget.value)}
                      >
                        {client === "desktop" && <option value="local">Local</option>}
                        {browserOrigin && <option value={browserOrigin}>This server</option>}
                        {currentMissing && (
                          <option value={current}>Current backend: {current}</option>
                        )}
                        {settings.connections
                          .filter((connection) => connection.endpoint !== browserOrigin)
                          .map((connection) => (
                            <option key={connection.endpoint} value={connection.endpoint}>
                              {connection.name} — {connection.endpoint}
                            </option>
                          ))}
                      </NativeSelect>
                    </Field>
                    {editing && (
                      <>
                        <Field data-invalid={error === "Enter a connection name." || undefined}>
                          <FieldLabel htmlFor="connection-name">Connection name</FieldLabel>
                          <Input
                            ref={nameInput}
                            id="connection-name"
                            value={name}
                            aria-invalid={error === "Enter a connection name." || undefined}
                            aria-describedby={
                              error === "Enter a connection name." ? "connection-error" : undefined
                            }
                            onChange={(event) => {
                              setName(event.currentTarget.value);
                              setError("");
                            }}
                            onKeyDown={(event) => pressOnEnter(event, saveButton.current)}
                          />
                        </Field>
                        <Field data-invalid={isAddressError(error) || undefined}>
                          <FieldLabel htmlFor="connection-address">Backend address</FieldLabel>
                          <Input
                            ref={addressInput}
                            id="connection-address"
                            type="url"
                            value={endpoint}
                            aria-invalid={isAddressError(error) || undefined}
                            aria-describedby={
                              isAddressError(error)
                                ? "connection-address-description connection-error"
                                : "connection-address-description"
                            }
                            onChange={(event) => {
                              setEndpoint(event.currentTarget.value);
                              setError("");
                            }}
                            onKeyDown={(event) => pressOnEnter(event, saveButton.current)}
                          />
                          <FieldDescription id="connection-address-description">
                            Use HTTP or HTTPS without credentials.
                          </FieldDescription>
                        </Field>
                      </>
                    )}
                  </FieldGroup>
                  {editing ? (
                    <DialogFooter>
                      <Button
                        id="connection-cancel-editing"
                        type="button"
                        variant="outline"
                        aria-keyshortcuts="Alt+C"
                        onClick={(event) => stopEditing(event.currentTarget.id)}
                      >
                        Cancel editing
                      </Button>
                      <Button
                        ref={saveButton}
                        type="button"
                        aria-keyshortcuts="Alt+S"
                        onClick={save}
                      >
                        Save connection
                      </Button>
                    </DialogFooter>
                  ) : (
                    <DialogFooter>
                      <Button
                        type="button"
                        variant="outline"
                        disabled={busy || quitPaused}
                        onClick={() => {
                          setName("");
                          setEndpoint("");
                          setError("");
                          setEditing("add");
                        }}
                      >
                        Add connection
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        disabled={busy || quitPaused || !entry}
                        onClick={() => {
                          if (!entry) return;
                          setName(entry.name);
                          setEndpoint(entry.endpoint);
                          setError("");
                          setEditing("edit");
                        }}
                      >
                        Edit connection
                      </Button>
                      <Button
                        id="connection-remove"
                        type="button"
                        variant="outline"
                        disabled={busy || quitPaused || !entry}
                        onClick={() => setRemoving(true)}
                      >
                        Remove connection
                      </Button>
                      <Button
                        type="button"
                        aria-keyshortcuts="Alt+S"
                        disabled={
                          busy || quitPaused || !selected || (selected === current && !resetPending)
                        }
                        onClick={() => void beginSwitch()}
                      >
                        {selected === current && resetPending ? "Reconnect" : "Switch"}
                      </Button>
                    </DialogFooter>
                  )}
                </>
              )}
              <DialogFooter>
                <Button
                  id="connection-close"
                  type="button"
                  variant="outline"
                  disabled={busy || quitPaused}
                  onClick={(event) => close(event.currentTarget.id)}
                >
                  Close
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
