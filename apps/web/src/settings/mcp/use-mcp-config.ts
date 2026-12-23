import { useLayoutEffect, useRef, useState } from "react";
import { validateMcpConfigRequest, type McpConfigRequest, type McpConfigState } from "contracts";
import { announceForeground } from "../../feedback/foreground-announcement";
import { toastForeground } from "../../feedback/foreground-toast";
import { captureRequestOwner, HttpError } from "../../platform/http";
import { chooseWorkingDirectory } from "../../platform/platform";
import { isQuitDraftPaused, registerQuitDraft } from "../../platform/quit-draft";
import { useLatestRead } from "../use-latest-read";
import { loadMcpConfig, saveMcpConfig } from "./mcp-api";
import { newMcpServerDraft, parseMcpServerDraft } from "./mcp-server-draft";

type Target = McpConfigRequest["target"];
type Mode = "global" | "selected" | "folder";
type Draft = { name: string; text: string; original?: string; isNew: boolean };
type Confirm = "close" | "reload" | "remove" | "draft";

function servers(state: McpConfigState): Record<string, unknown> {
  const config = state.target.scope === "global" ? state.personal : state.project;
  const value = config?.mcpServers;
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value : {};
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

export function useMcpConfig(sessionId: string | undefined, available: boolean) {
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState<Target>({ scope: "global" });
  const [state, setState] = useState<McpConfigState>();
  const [stateOwner, setStateOwner] = useState<() => boolean>(() => () => false);
  const [folder, setFolder] = useState<string>();
  const [draft, setDraft] = useState<Draft>();
  const [busy, setBusy] = useState(false);
  const [sessionBusy, setSessionBusy] = useState(false);
  const [error, setError] = useState("");
  const [nameError, setNameError] = useState<{ message: string }>();
  const [notice, setNotice] = useState("");
  const [needsReload, setNeedsReload] = useState(false);
  const [confirm, setConfirm] = useState<Confirm>();
  const pending = useRef(false);
  const currentSession = useRef(sessionId);
  const selectionVersion = useRef(0);
  const currentAvailable = useRef(available);
  const { reading, isReading, start, invalidate } = useLatestRead();
  const binding = state?.target ?? target;
  const selectedChanged =
    binding.project?.kind === "selected" && binding.project.sessionId !== sessionId;
  const connectionChanged = Boolean(state && !stateOwner());
  const dirty = Boolean(draft && (draft.isNew || draft.text !== draft.original));

  useLayoutEffect(() => {
    if (currentSession.current !== sessionId) selectionVersion.current++;
    if (isReading() && (currentSession.current !== sessionId || !available)) {
      invalidate();
      if (!available) {
        const message = "Connection changed. Reload MCP configuration before continuing.";
        // oxlint-disable-next-line react/set-state-in-effect -- Reports a lost connection once.
        setError(message);
        toastForeground(message, "error");
      }
    }
    currentSession.current = sessionId;
    currentAvailable.current = available;
  }, [sessionId, available, isReading, invalidate]);

  useLayoutEffect(() => {
    if (!open) return;
    const check = async () => {
      if (pending.current || isReading() || sessionBusy)
        throw new Error("Wait for the MCP operation to finish.");
      if (dirty || needsReload) throw new Error("Save or discard the MCP draft before quitting.");
    };
    return registerQuitDraft({ prepare: check, settle: check });
  }, [open, dirty, needsReload, isReading, sessionBusy]);

  function report(message: string) {
    setError(message);
    toastForeground(message, "error");
  }

  async function load(next: Target, message?: string) {
    if (pending.current || !available || isQuitDraftPaused()) return;
    const operation = start();
    const ownerIsCurrent = captureRequestOwner();
    const active = () =>
      operation.active() &&
      ownerIsCurrent() &&
      currentAvailable.current &&
      (next.project?.kind !== "selected" || next.project.sessionId === currentSession.current);
    setError("");
    setNotice("");
    try {
      const loaded = await loadMcpConfig(next);
      if (!active()) return;
      if (!sameTarget(loaded.target, next))
        throw new Error("The returned MCP configuration has a different target.");
      setStateOwner(() => ownerIsCurrent);
      setState(loaded);
      setDraft(undefined);
      setNeedsReload(false);
      if (message) {
        setNotice(message);
        announceForeground(message);
      }
    } catch (reason) {
      if (active()) report(reason instanceof Error ? reason.message : "Cannot load MCP settings.");
    } finally {
      operation.finish();
    }
  }

  function openDialog() {
    const next: Target = {
      scope: "global",
      ...(sessionId ? { project: { kind: "selected" as const, sessionId } } : {}),
    };
    setTarget(next);
    setState(undefined);
    setFolder(undefined);
    setDraft(undefined);
    setNameError(undefined);
    setConfirm(undefined);
    setNeedsReload(false);
    setOpen(true);
    void load(next, "MCP configuration loaded.");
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
    if (dirty || needsReload || pending.current || sessionBusy || !available) return;
    setTarget(next);
    setState(undefined);
    setDraft(undefined);
    void load(next, "MCP configuration loaded.");
  }

  async function chooseFolder(backendFolder?: string) {
    if (dirty || needsReload || pending.current || isReading() || sessionBusy || !available) return;
    if (isQuitDraftPaused()) return;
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
      setState(undefined);
      pending.current = false;
      await load(next, "MCP project configuration loaded.");
    } catch (reason) {
      report(reason instanceof Error ? reason.message : "Cannot choose the project folder.");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  async function change(remove: boolean) {
    if (
      !state ||
      !draft ||
      pending.current ||
      isReading() ||
      sessionBusy ||
      !available ||
      needsReload ||
      selectedChanged ||
      !stateOwner()
    )
      return;
    if (isQuitDraftPaused()) return;
    let request: McpConfigRequest;
    const invalidName = !draft.name.trim()
      ? "Enter a server name."
      : !remove && draft.isNew && Object.hasOwn(servers(state), draft.name)
        ? "A server with this name already exists in this scope."
        : "";
    if (invalidName) {
      setError("");
      setNameError({ message: invalidName });
      toastForeground(invalidName, "error");
      return;
    }
    try {
      request = validateMcpConfigRequest({
        action: "save",
        target: state.target,
        revisions: state.revisions,
        projectTrusted: state.projectTrusted,
        changes: [
          remove
            ? { action: "remove", server: draft.name, path: [] }
            : {
                action: "set",
                server: draft.name,
                path: [],
                value: parseMcpServerDraft(draft.text),
              },
        ],
      });
      if (request.action !== "save") throw new Error("Invalid MCP save request.");
    } catch (reason) {
      report(reason instanceof Error ? reason.message : "Invalid MCP configuration.");
      document.querySelector<HTMLElement>("#mcp-server-json")?.focus();
      return;
    }
    pending.current = true;
    setBusy(true);
    setConfirm(undefined);
    setError("");
    setNotice("");
    const ownerIsCurrent = captureRequestOwner();
    const originalSelectionVersion = selectionVersion.current;
    const stillCurrent = () =>
      ownerIsCurrent() &&
      currentAvailable.current &&
      (state.target.project?.kind !== "selected" ||
        (state.target.project.sessionId === currentSession.current &&
          selectionVersion.current === originalSelectionVersion));
    try {
      await saveMcpConfig(request);
      if (!stillCurrent()) {
        setNeedsReload(true);
        report("MCP configuration was saved on the original backend. Reload before continuing.");
        return;
      }
      try {
        const loaded = await loadMcpConfig(state.target);
        if (!stillCurrent() || !sameTarget(loaded.target, state.target))
          throw new Error("The connection or target changed.");
        setStateOwner(() => ownerIsCurrent);
        setState(loaded);
        setDraft(undefined);
        setNeedsReload(false);
        const message = "MCP configuration saved. Reload each affected conversation to apply it.";
        setNotice(message);
        announceForeground(message);
      } catch {
        setNeedsReload(true);
        report(
          "MCP configuration was saved, but could not be reloaded. Copy your draft before reloading.",
        );
      }
    } catch (reason) {
      const known =
        reason instanceof HttpError &&
        reason.status >= 400 &&
        reason.status < 500 &&
        Boolean(reason.code);
      if (
        !known ||
        !stillCurrent() ||
        (reason instanceof HttpError && reason.code === "mcp-config-conflict")
      )
        setNeedsReload(true);
      const message = reason instanceof Error ? reason.message : "Cannot save MCP configuration.";
      report(
        known && stillCurrent()
          ? message
          : `${message} The outcome is unconfirmed; reload before retrying.`,
      );
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  function reload() {
    const next = selectedChanged
      ? (targetFor(target.scope === "global" ? "global" : "selected") ?? {
          scope: "global" as const,
        })
      : target;
    setTarget(next);
    void load(next, "MCP configuration reloaded.");
  }

  return {
    open,
    target,
    state,
    serverNames: state ? Object.keys(servers(state)) : [],
    folder,
    draft,
    busy: busy || reading,
    reading,
    sessionBusy,
    error,
    nameError,
    notice,
    needsReload,
    confirm,
    dirty,
    selectedChanged,
    connectionChanged,
    setDraft,
    setName: (name: string) => {
      setNameError(undefined);
      setDraft((previous) => previous && { ...previous, name });
    },
    setConfirm,
    setSessionBusy,
    openDialog,
    chooseFolder,
    selectMode: (mode: Mode) => {
      const next = targetFor(mode);
      if (next) switchTo(next);
    },
    edit: (name: string) => {
      if (!state || dirty || needsReload) return;
      const entries = servers(state);
      if (!Object.hasOwn(entries, name)) return;
      const value = entries[name];
      if (value === undefined) return;
      const text = JSON.stringify(value, null, 2);
      setNameError(undefined);
      setDraft({ name, text, original: text, isNew: false });
    },
    add: (kind: "stdio" | "http" | "override") => {
      if (!state || dirty || needsReload) return;
      setNameError(undefined);
      setDraft({ name: "", text: newMcpServerDraft(kind), isNew: true });
    },
    save: () => void change(false),
    remove: () => setConfirm("remove"),
    close: () => {
      if (pending.current || sessionBusy) return;
      if (isReading()) invalidate();
      if (dirty || needsReload) setConfirm("close");
      else setOpen(false);
    },
    reload: () => (dirty || needsReload ? setConfirm("reload") : reload()),
    discard: () => {
      const action = confirm;
      setConfirm(undefined);
      if (action === "close") setOpen(false);
      if (action === "reload") reload();
      if (action === "remove") void change(true);
      if (action === "draft") setDraft(undefined);
    },
    cancelDraft: () => {
      if (dirty) setConfirm("draft");
      else setDraft(undefined);
    },
  };
}
