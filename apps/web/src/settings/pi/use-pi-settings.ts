import { useLayoutEffect, useRef, useState } from "react";
import {
  getPiSettingsField,
  type PiSettingsField,
  type PiSettingsRequest,
  type PiSettingsState,
} from "contracts";
import { announceForeground } from "../../feedback/foreground-announcement";
import { toastForeground } from "../../feedback/foreground-toast";
import { captureRequestOwner, HttpError } from "../../platform/http";
import { chooseWorkingDirectory } from "../../platform/platform";
import { isQuitDraftPaused, registerQuitDraft } from "../../platform/quit-draft";
import { loadPiSetting, savePiSetting } from "./pi-settings-api";
import { formatPiSetting, parsePiSetting } from "./pi-settings-draft";
import { useLatestRead } from "../use-latest-read";

type Target = PiSettingsRequest["target"];
type Mode = "global" | "selected" | "folder";
type Confirmation = "close" | "reload" | "clear";

function draftFor(state: PiSettingsState) {
  const saved = state.target.scope === "global" ? state.global : state.project;
  return formatPiSetting(saved?.present ? saved.value : state.effective?.value);
}

function sameTarget(left: Target, right: Target) {
  if (left.scope !== right.scope || left.project?.kind !== right.project?.kind) return false;
  if (!left.project || !right.project) return !left.project && !right.project;
  return left.project.kind === "selected" && right.project.kind === "selected"
    ? left.project.sessionId === right.project.sessionId
    : left.project.kind === "folder" &&
        right.project.kind === "folder" &&
        left.project.cwd === right.project.cwd;
}

export function usePiSettings(sessionId: string | undefined, available: boolean) {
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState<Target>({ scope: "global" });
  const [field, setField] = useState<PiSettingsField>("compaction.enabled");
  const [model, setModel] = useState("");
  const [folder, setFolder] = useState<string>();
  const [state, setState] = useState<PiSettingsState>();
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const { reading, isReading, start: startRead, invalidate: invalidateRead } = useLatestRead();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [needsReload, setNeedsReload] = useState(false);
  const [confirm, setConfirm] = useState<Confirmation>();
  const pending = useRef(false);
  const currentSession = useRef(sessionId);
  const currentAvailable = useRef(available);
  const dirty = Boolean(state && draft !== draftFor(state));
  const binding = state?.target ?? target;
  const selectedChanged =
    binding.project?.kind === "selected" && binding.project.sessionId !== sessionId;

  useLayoutEffect(() => {
    if (
      isReading() &&
      (currentSession.current !== sessionId || currentAvailable.current !== available)
    ) {
      invalidateRead();
      if (!available) {
        const message = "Connection changed. Reload the setting before continuing.";
        // oxlint-disable-next-line react/set-state-in-effect -- Reports a lost connection once.
        setError(message);
        toastForeground(message, "error");
      }
    }
    currentSession.current = sessionId;
    currentAvailable.current = available;
  }, [sessionId, available, isReading, invalidateRead]);

  useLayoutEffect(() => {
    if (!open) return;
    const check = async () => {
      if (pending.current || isReading())
        throw new Error("Wait for the Pi settings operation to finish.");
      if (dirty || needsReload)
        throw new Error("Save or discard the Pi settings draft before quitting.");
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

  function request(nextTarget: Target, nextField: PiSettingsField, nextModel: string) {
    return {
      action: "load" as const,
      target: nextTarget,
      field: nextField,
      ...(getPiSettingsField(nextField)?.model ? { model: nextModel } : {}),
    };
  }

  function accept(loaded: PiSettingsState) {
    setState(loaded);
    setDraft(draftFor(loaded));
    setNeedsReload(false);
  }

  async function load(
    nextTarget: Target,
    nextField: PiSettingsField,
    nextModel: string,
    successMessage?: string,
  ) {
    if (pending.current || !available) return;
    if (isQuitDraftPaused()) {
      announceForeground("Quit is in progress.");
      return;
    }
    const operation = startRead();
    const active = () =>
      operation.active() &&
      currentAvailable.current &&
      (nextTarget.project?.kind !== "selected" ||
        nextTarget.project.sessionId === currentSession.current);
    setError("");
    setNotice("");
    try {
      const loaded = await loadPiSetting(request(nextTarget, nextField, nextModel));
      if (!active()) return;
      if (
        loaded.field !== nextField ||
        loaded.model !== (getPiSettingsField(nextField)?.model ? nextModel : undefined) ||
        !sameTarget(loaded.target, nextTarget)
      )
        throw new Error("Pi returned a different setting. Reload before continuing.");
      accept(loaded);
      if (successMessage) {
        setNotice(successMessage);
        announceForeground(successMessage);
      }
    } catch (reason) {
      if (active())
        report(reason instanceof Error ? reason.message : "Cannot load the Pi setting.");
    } finally {
      operation.finish();
    }
  }

  function openDialog() {
    const nextTarget: Target = {
      scope: "global",
      ...(sessionId ? { project: { kind: "selected" as const, sessionId } } : {}),
    };
    setTarget(nextTarget);
    setField("compaction.enabled");
    setModel("");
    setFolder(undefined);
    setState(undefined);
    setNeedsReload(false);
    setConfirm(undefined);
    setOpen(true);
    void load(nextTarget, "compaction.enabled", "", "Pi setting loaded.");
  }

  function switchTo(nextTarget: Target, nextField: PiSettingsField, nextModel: string) {
    if (pending.current || !available) return;
    if (isQuitDraftPaused()) {
      announceForeground("Quit is in progress.");
      return;
    }
    setTarget(nextTarget);
    setField(nextField);
    setModel(nextModel);
    setState(undefined);
    setError("");
    setNotice("");
    if (!getPiSettingsField(nextField)?.model || /^[^/]+\/.+$/u.test(nextModel))
      void load(nextTarget, nextField, nextModel, "Pi setting loaded.");
    else invalidateRead();
  }

  function targetFor(mode: Mode): Target | undefined {
    if (mode === "folder")
      return folder ? { scope: "project", project: { kind: "folder", cwd: folder } } : undefined;
    if (mode === "selected")
      return sessionId ? { scope: "project", project: { kind: "selected", sessionId } } : undefined;
    const project = target.project;
    return {
      scope: "global",
      ...(project?.kind === "folder"
        ? { project }
        : sessionId
          ? { project: { kind: "selected" as const, sessionId } }
          : {}),
    };
  }

  async function chooseFolder(backendFolder?: string) {
    if (!begin()) return;
    const ownerIsCurrent = captureRequestOwner();
    try {
      const cwd = backendFolder ?? (await chooseWorkingDirectory());
      if (!cwd) return;
      if (!ownerIsCurrent())
        throw new Error("The connection changed. Reload the setting before continuing.");
      const nextTarget: Target = { scope: "project", project: { kind: "folder", cwd } };
      setFolder(cwd);
      setTarget(nextTarget);
      setState(undefined);
      setNotice("");
      const canLoad = !getPiSettingsField(field)?.model || /^[^/]+\/.+$/u.test(model);
      if (canLoad) {
        const loaded = await loadPiSetting(request(nextTarget, field, model));
        if (!ownerIsCurrent())
          throw new Error("The connection changed. Reload the setting before continuing.");
        accept(loaded);
      }
      const message = canLoad
        ? "Project folder selected. Pi setting loaded."
        : "Project folder selected. Enter a model key to load its setting.";
      setNotice(message);
      announceForeground(message);
    } catch (reason) {
      report(reason instanceof Error ? reason.message : "Cannot choose the project folder.");
    } finally {
      finish();
    }
  }

  async function change(clear: boolean) {
    if (!state || selectedChanged || !begin()) return;
    const value = clear ? null : parsePiSetting(field, draft);
    if (value === undefined) {
      report("Enter a valid value for this setting.");
      finish();
      return;
    }
    setNotice("");
    try {
      const result = await savePiSetting({
        action: "save",
        target: state.target,
        field: state.field,
        ...(state.model === undefined ? {} : { model: state.model }),
        revisions: state.revisions,
        projectTrust: state.projectTrust,
        value,
      });
      setNotice(result.message);
      announceForeground(result.message);
      try {
        accept(await loadPiSetting(request(target, field, model)));
      } catch {
        setNeedsReload(true);
        report(
          "The setting was saved, but could not be reloaded. Copy your draft before reloading.",
        );
      }
    } catch (reason) {
      const known =
        reason instanceof HttpError && reason.status >= 400 && reason.status < 500 && reason.code;
      if (!known || (reason instanceof HttpError && reason.code === "pi-settings-conflict"))
        setNeedsReload(true);
      const message = reason instanceof Error ? reason.message : "Cannot save the Pi setting.";
      report(known ? message : `${message} The outcome is unconfirmed; reload before retrying.`);
    } finally {
      finish();
    }
  }

  function reload() {
    const nextTarget = selectedChanged
      ? (targetFor(target.scope === "global" ? "global" : "selected") ?? {
          scope: "global" as const,
        })
      : target;
    setTarget(nextTarget);
    void load(nextTarget, field, model, "Pi setting reloaded.");
  }

  return {
    open,
    target,
    field,
    model,
    folder,
    state,
    draft,
    busy: busy || reading,
    reading,
    error,
    notice,
    needsReload,
    confirm,
    dirty,
    selectedChanged,
    setDraft,
    setConfirm,
    openDialog,
    selectMode: (mode: Mode) => {
      const next = targetFor(mode);
      if (next) switchTo(next, field, model);
    },
    selectField: (next: PiSettingsField) => switchTo(target, next, model),
    setModel: (next: string) => {
      invalidateRead();
      setModel(next);
      setState(undefined);
    },
    chooseFolder,
    loadModel: () => void load(target, field, model, "Model setting loaded."),
    save: () => void change(false),
    clear: () => {
      const definition = getPiSettingsField(field);
      // Clearing a saved resource list loses every path in it, so ask first.
      const resourceList = definition?.group === "Resources" && definition.kind === "lines";
      if (dirty || resourceList) setConfirm("clear");
      else void change(true);
    },
    revert: () => {
      if (!state) return;
      setDraft(draftFor(state));
      announceForeground("Draft reverted.");
    },
    close: () => {
      if (pending.current) return;
      if (isReading()) invalidateRead();
      if (dirty || needsReload) setConfirm("close");
      else setOpen(false);
    },
    reload: () => (dirty || needsReload ? setConfirm("reload") : reload()),
    discard: () => {
      const action = confirm;
      setConfirm(undefined);
      if (action === "close") setOpen(false);
      if (action === "reload") reload();
      if (action === "clear") void change(true);
    },
  };
}
