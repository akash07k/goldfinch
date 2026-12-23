import { useLayoutEffect, useRef, useState } from "react";
import type { ProviderDefaultsRequest, ProviderDefaultsState } from "contracts";
import { announceForeground } from "../../../feedback/foreground-announcement";
import { toastForeground } from "../../../feedback/foreground-toast";
import { captureRequestOwner, HttpError } from "../../../platform/http";
import { chooseWorkingDirectory } from "../../../platform/platform";
import { isQuitDraftPaused, registerQuitDraft } from "../../../platform/quit-draft";
import { loadProviderDefaults, saveProviderDefaults } from "./provider-defaults-api";
import type { DefaultDraft, DefaultTargetMode } from "./provider-defaults-fields";
import { useLatestRead } from "../../use-latest-read";

type Target = ProviderDefaultsRequest["target"];
type Choice = Extract<ProviderDefaultsRequest, { action: "save" }>["scopeChoice"];
type Confirmation = "scope" | "unknown" | "clear" | "close" | "reload";

function savedDraft(state: ProviderDefaultsState): DefaultDraft {
  const pair = state.target.scope === "global" ? state.global : state.project;
  return { provider: pair?.provider.value ?? "", model: pair?.model.value ?? "" };
}

export function useProviderDefaults(sessionId: string | undefined, available: boolean) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<ProviderDefaultsState>();
  const [requested, setRequested] = useState<Target>();
  const [draft, setDraft] = useState<DefaultDraft>({ provider: "", model: "" });
  const [folder, setFolder] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [needsReload, setNeedsReload] = useState(false);
  const [confirm, setConfirm] = useState<Confirmation>();
  const pending = useRef(false);
  const { reading, isReading, start: startRead, invalidate: invalidateRead } = useLatestRead();
  const readSession = useRef<string>(undefined);
  const saved = state ? savedDraft(state) : { provider: "", model: "" };
  const dirty = Boolean(
    state && (saved.provider !== draft.provider || saved.model !== draft.model),
  );

  useLayoutEffect(() => {
    if (
      isReading() &&
      (!available || (readSession.current !== undefined && readSession.current !== sessionId))
    ) {
      invalidateRead();
      const message = available
        ? "The selected conversation changed. Reload defaults before continuing."
        : "Connection changed. Reload defaults before continuing.";
      setError(message);
      toastForeground(message, "error");
    }
  }, [sessionId, available, isReading, invalidateRead]);

  useLayoutEffect(() => {
    if (!open) return;
    const check = async () => {
      if (pending.current || isReading())
        throw new Error("Wait for the default settings operation to finish.");
      if (dirty || needsReload)
        throw new Error("Save or discard the provider default draft before quitting.");
    };
    return registerQuitDraft({ prepare: check, settle: check });
  }, [open, dirty, needsReload, isReading]);

  function report(message: string) {
    setError(message);
    toastForeground(message, "error");
  }

  function begin() {
    if (pending.current || isReading() || !available) return false;
    if (isQuitDraftPaused()) {
      announceForeground("Quit is in progress.");
      return false;
    }
    pending.current = true;
    setBusy(true);
    setError("");
    return true;
  }

  function finish() {
    pending.current = false;
    setBusy(false);
  }

  function accept(loaded: ProviderDefaultsState) {
    setState(loaded);
    setDraft(savedDraft(loaded));
    setNeedsReload(false);
  }

  async function load(target: Target, notify = false) {
    if (pending.current || !available) return;
    if (isQuitDraftPaused()) {
      announceForeground("Quit is in progress.");
      return;
    }
    readSession.current =
      target.project?.kind === "selected" ? target.project.sessionId : undefined;
    setRequested(target);
    const operation = startRead();
    // Keep the failure and its Retry button in place until the retry has a result.
    if (state) setError("");
    try {
      const loaded = await loadProviderDefaults(target);
      if (!operation.active()) return;
      accept(loaded);
      setError("");
      const message = notify ? "Pi defaults reloaded." : "Pi defaults loaded.";
      setNotice(message);
      announceForeground(message);
    } catch (reason) {
      if (operation.active())
        report(reason instanceof Error ? reason.message : "Cannot load Pi defaults.");
    } finally {
      operation.finish();
    }
  }

  function targetFor(mode: DefaultTargetMode): Target | undefined {
    if (mode === "folder")
      return folder ? { scope: "project", project: { kind: "folder", cwd: folder } } : undefined;
    if (mode === "selected")
      return sessionId ? { scope: "project", project: { kind: "selected", sessionId } } : undefined;
    const project = state?.target.project;
    return {
      scope: "global",
      ...(project?.kind === "folder"
        ? { project }
        : sessionId && (!state || project?.kind === "selected")
          ? { project: { kind: "selected" as const, sessionId } }
          : {}),
    };
  }

  function openDialog() {
    setOpen(true);
    setState(undefined);
    setFolder(undefined);
    setConfirm(undefined);
    setNeedsReload(false);
    setNotice("");
    setError("");
    void load({
      scope: "global",
      ...(sessionId ? { project: { kind: "selected", sessionId } } : {}),
    });
  }

  function select(mode: DefaultTargetMode, notify = false) {
    const target = targetFor(mode);
    if (target) void load(target, notify);
  }

  async function chooseFolder(backendFolder?: string) {
    if (!begin()) return;
    const ownerIsCurrent = captureRequestOwner();
    let attempted = false;
    setNotice("");
    try {
      const cwd = backendFolder ?? (await chooseWorkingDirectory());
      if (cwd) {
        attempted = true;
        if (!ownerIsCurrent())
          throw new Error("The connection changed. Reload defaults before continuing.");
        const loaded = await loadProviderDefaults({
          scope: "project",
          project: { kind: "folder", cwd },
        });
        if (!ownerIsCurrent())
          throw new Error("The connection changed. Reload defaults before continuing.");
        setFolder(cwd);
        accept(loaded);
        const message = "Project folder selected. Defaults loaded.";
        setNotice(message);
        announceForeground(message);
      }
    } catch (reason) {
      if (attempted) {
        setState(undefined);
        setFolder(undefined);
      }
      report(reason instanceof Error ? reason.message : "Cannot choose the project folder.");
    } finally {
      finish();
    }
  }

  async function change(pair: DefaultDraft | null, scopeChoice: Choice) {
    if (!state || !begin()) return;
    setNotice("");
    try {
      const result = await saveProviderDefaults({
        action: "save",
        target: state.target,
        revisions: state.revisions,
        projectTrust: state.projectTrust,
        pair,
        scopeChoice,
      });
      if (result.status !== "saved") {
        setConfirm(result.status === "scope-confirmation-required" ? "scope" : "unknown");
        return;
      }
      setConfirm(undefined);
      try {
        accept(await loadProviderDefaults(state.target));
        const message =
          pair && scopeChoice === "keep"
            ? "Default saved without changing the model scope; it may not be used."
            : pair
              ? "Default saved for future conversations."
              : "Saved default cleared.";
        setNotice(message);
        announceForeground(message);
      } catch {
        setNeedsReload(true);
        report(
          "The change succeeded, but defaults could not be reloaded. Copy your draft before reloading.",
        );
      }
    } catch (reason) {
      const known =
        reason instanceof HttpError && reason.status >= 400 && reason.status < 500 && reason.code;
      if (!known || (reason instanceof HttpError && reason.code === "provider-defaults-conflict"))
        setNeedsReload(true);
      const message = reason instanceof Error ? reason.message : "Cannot save Pi defaults.";
      report(known ? message : `${message} The outcome is unconfirmed; reload before retrying.`);
      setConfirm(undefined);
    } finally {
      finish();
    }
  }

  function close() {
    if (pending.current) return;
    if (isReading()) invalidateRead();
    if (dirty || needsReload) setConfirm("close");
    else setOpen(false);
  }

  function reload() {
    if (!state) return;
    const project = state.target.project;
    const mode: DefaultTargetMode =
      state.target.scope === "global"
        ? "global"
        : project?.kind === "folder"
          ? "folder"
          : sessionId
            ? "selected"
            : "global";
    select(mode, true);
  }

  return {
    open,
    state,
    draft,
    folder,
    busy: busy || reading,
    writing: busy,
    requested: reading ? requested : undefined,
    error,
    notice,
    needsReload,
    confirm,
    dirty,
    setDraft,
    setConfirm,
    openDialog,
    select,
    chooseFolder,
    change,
    close,
    revert: () => {
      setDraft(saved);
      announceForeground("Draft reverted.");
    },
    reload: () => (dirty || needsReload ? setConfirm("reload") : reload()),
    discard: () => {
      const action = confirm;
      setConfirm(undefined);
      if (action === "close") setOpen(false);
      else if (action === "reload") reload();
    },
    retry: () => select("global", true),
    globalOnly: () => void load({ scope: "global" }, true),
  };
}
