import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { PackageInspection, PackageManagerRequest, PackageOperation } from "contracts";
import { announceForeground } from "../../feedback/foreground-announcement";
import { toastForeground } from "../../feedback/foreground-toast";
import { useDeferredErrorToast } from "../../feedback/use-deferred-error-toast";
import { captureRequestOwner, HttpError } from "../../platform/http";
import { chooseWorkingDirectory } from "../../platform/platform";
import { isQuitDraftPaused } from "../../platform/quit-draft";
import { useLatestRead } from "../use-latest-read";
import { inspectPackages, readPackageOperation, startPackageOperation } from "./package-api";

type Target = PackageManagerRequest["target"];
type Mode = "global" | "selected" | "folder";
type Confirmation = { action: "update" } | { action: "remove"; source: string };

function sameTarget(a: Target, b: Target) {
  if (a.scope !== b.scope || a.project?.kind !== b.project?.kind) return false;
  if (!a.project || !b.project) return !a.project && !b.project;
  return a.project.kind === "selected" && b.project.kind === "selected"
    ? a.project.sessionId === b.project.sessionId
    : a.project.kind === "folder" && b.project.kind === "folder" && a.project.cwd === b.project.cwd;
}

export function usePackages(sessionId: string | undefined, available: boolean) {
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState<Target>({ scope: "global" });
  const [inspection, setInspection] = useState<PackageInspection>();
  const [owner, setOwner] = useState<() => boolean>(() => () => false);
  const [folder, setFolder] = useState<string>();
  const [source, setSource] = useState("");
  const [operation, setOperation] = useState<PackageOperation | null>(null);
  const [pollReady, setPollReady] = useState(false);
  const [pollOwner, setPollOwner] = useState<() => boolean>(() => () => false);
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [needsReload, setNeedsReload] = useState(false);
  const [error, setError] = useState("");
  const [pollError, setPollError] = useState("");
  const [confirm, setConfirm] = useState<Confirmation>();
  const currentSession = useRef(sessionId);
  const currentAvailable = useRef(available);
  const pending = useRef(false);
  const pollVersion = useRef(0);
  const pollFailed = useRef(false);
  const seenRunning = useRef<string | undefined>(undefined);
  const { reading, isReading, start, invalidate } = useLatestRead();
  const { report: reportPollError, clear: clearPollError } = useDeferredErrorToast();
  const selectedChanged =
    target.project?.kind === "selected" && target.project.sessionId !== sessionId;
  const connectionChanged = Boolean(inspection && !owner());
  // Excludes reading: a newer scope choice may replace an inspection in progress.
  const switchLocked =
    !available ||
    busy ||
    !pollReady ||
    !pollOwner() ||
    uncertain ||
    needsReload ||
    selectedChanged ||
    connectionChanged ||
    operation?.status === "running" ||
    operation?.status === "uncertain";
  const locked = reading || switchLocked;

  useLayoutEffect(() => {
    if (isReading() && (currentSession.current !== sessionId || !available)) {
      invalidate();
      if (!available) {
        const message = "Connection changed. Reload package declarations before continuing.";
        // oxlint-disable-next-line react/set-state-in-effect -- Reports a lost connection once.
        setError(message);
        toastForeground(message, "error");
      }
    }
    currentSession.current = sessionId;
    currentAvailable.current = available;
  }, [sessionId, available, invalidate, isReading]);

  useEffect(() => {
    if (!open || !available) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const ownerIsCurrent = captureRequestOwner();
    const poll = async () => {
      const version = pollVersion.current;
      try {
        const next = await readPackageOperation();
        if (!active || !ownerIsCurrent() || version !== pollVersion.current) return;
        setOperation(next);
        setPollReady(true);
        setPollOwner(() => ownerIsCurrent);
        setPollError("");
        pollFailed.current = false;
        clearPollError();
        if (next?.status === "running") seenRunning.current = next.id;
        else if (next && seenRunning.current === next.id) {
          seenRunning.current = undefined;
          setNeedsReload(true);
          announceForeground(next.message);
        }
      } catch (reason) {
        if (active && ownerIsCurrent() && version === pollVersion.current) {
          setPollReady(false);
          setPollError(reason instanceof Error ? reason.message : "Cannot read package operation.");
          if (!pollFailed.current) {
            pollFailed.current = true;
            reportPollError(
              "Cannot read package operation. Package changes are disabled until operation status is available.",
            );
          }
        }
      } finally {
        if (active && ownerIsCurrent()) timer = setTimeout(() => void poll(), 1000);
      }
    };
    void poll();
    return () => {
      active = false;
      clearTimeout(timer);
      pollFailed.current = false;
      clearPollError();
    };
  }, [open, available, clearPollError, reportPollError]);

  function report(message: string) {
    setError(message);
    toastForeground(message, "error");
  }

  async function load(next: Target, clearUncertainty = false) {
    if (pending.current || !available || isQuitDraftPaused()) return;
    const read = start();
    const ownerIsCurrent = captureRequestOwner();
    const active = () =>
      read.active() &&
      ownerIsCurrent() &&
      currentAvailable.current &&
      (next.project?.kind !== "selected" || next.project.sessionId === currentSession.current);
    setError("");
    try {
      const state = await inspectPackages(next);
      if (!active()) return;
      if (!sameTarget(state.target, next)) throw new Error("The returned package target changed.");
      setInspection(state);
      setOwner(() => ownerIsCurrent);
      setNeedsReload(false);
      if (clearUncertainty) setUncertain(false);
      announceForeground("Package declarations loaded.");
    } catch (reason) {
      if (active())
        report(reason instanceof Error ? reason.message : "Cannot inspect Pi packages.");
    } finally {
      read.finish();
    }
  }

  function targetFor(mode: Mode): Target | undefined {
    if (mode === "selected")
      return sessionId ? { scope: "project", project: { kind: "selected", sessionId } } : undefined;
    if (mode === "folder")
      return folder ? { scope: "project", project: { kind: "folder", cwd: folder } } : undefined;
    return {
      scope: "global",
      ...(target.project?.kind === "folder"
        ? { project: target.project }
        : sessionId
          ? { project: { kind: "selected" as const, sessionId } }
          : {}),
    };
  }

  function switchTo(next: Target) {
    if (switchLocked) return;
    setTarget(next);
    setInspection(undefined);
    void load(next);
  }

  async function chooseFolder(backendFolder?: string) {
    if (locked || pending.current || isQuitDraftPaused()) return;
    pending.current = true;
    setBusy(true);
    const ownerIsCurrent = captureRequestOwner();
    try {
      const cwd = backendFolder ?? (await chooseWorkingDirectory());
      if (!cwd) return;
      if (!ownerIsCurrent())
        throw new Error("Connection changed. Choose the project folder again.");
      const next: Target = { scope: "project", project: { kind: "folder", cwd } };
      setFolder(cwd);
      setTarget(next);
      setInspection(undefined);
      pending.current = false;
      await load(next);
    } catch (reason) {
      report(reason instanceof Error ? reason.message : "Cannot choose the project folder.");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  async function mutate(action: "install" | "remove" | "update", input?: string) {
    if (!inspection || locked || pending.current || isQuitDraftPaused()) return;
    const request =
      action === "update"
        ? { action, target: inspection.target, revision: inspection.revision }
        : { action, target: inspection.target, revision: inspection.revision, source: input ?? "" };
    if (action !== "update" && !input?.trim()) {
      report("Enter a package source.");
      return;
    }
    pending.current = true;
    pollVersion.current++;
    setBusy(true);
    setConfirm(undefined);
    setError("");
    const ownerIsCurrent = captureRequestOwner();
    try {
      const next = await startPackageOperation(request);
      if (!ownerIsCurrent() || !currentAvailable.current) {
        setUncertain(true);
        report("The operation started on the original backend. Check it before retrying.");
        return;
      }
      setOperation(next);
      setNeedsReload(true);
      seenRunning.current = next.id;
      if (action === "install") setSource("");
      announceForeground("Package operation started.");
    } catch (reason) {
      const known = reason instanceof HttpError && reason.status >= 400 && reason.status < 500;
      const detail = reason instanceof Error ? reason.message : "Cannot start package operation.";
      if (!known || !ownerIsCurrent()) {
        setUncertain(true);
        report(`${detail} The outcome is unconfirmed; check the backend before retrying.`);
      } else report(detail);
    } finally {
      pollVersion.current++;
      pending.current = false;
      setBusy(false);
    }
  }

  function reload() {
    const next = selectedChanged
      ? (targetFor(target.scope === "global" ? "global" : "selected") ?? { scope: "global" })
      : target;
    setTarget(next);
    void load(next, true);
  }

  return {
    open,
    target,
    inspection,
    folder,
    source,
    operation,
    error,
    pollError,
    confirm,
    busy,
    reading,
    locked,
    switchLocked,
    selectedChanged,
    connectionChanged,
    uncertain,
    needsReload,
    pollReady: pollReady && pollOwner(),
    setSource,
    setConfirm,
    openDialog: () => {
      const next: Target = {
        scope: "global",
        ...(sessionId ? { project: { kind: "selected", sessionId } } : {}),
      };
      setTarget(next);
      setInspection(undefined);
      setPollReady(false);
      setOpen(true);
      void load(next);
    },
    close: () => {
      if (isReading()) invalidate();
      setConfirm(undefined);
      setOpen(false);
    },
    chooseFolder,
    selectMode: (mode: Mode) => {
      const next = targetFor(mode);
      if (next) switchTo(next);
    },
    reload,
    install: () => void mutate("install", source),
    confirmAction: () => {
      if (confirm)
        void mutate(confirm.action, confirm.action === "remove" ? confirm.source : undefined);
    },
  };
}
