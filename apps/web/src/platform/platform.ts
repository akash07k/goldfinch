import type { SessionDeletionTarget } from "contracts";
import type { FrontendDiagnostic } from "./frontend-diagnostics";
import { isRemoteMode } from "./http";

type DesktopAction =
  | "probe"
  | "status"
  | "open-logs"
  | "open-settings"
  | "quit"
  | "uncaught-error"
  | "unhandled-rejection";

declare global {
  interface Window {
    __TAURI__?: {
      core: {
        invoke<T>(command: string, args?: Record<string, unknown>): Promise<T>;
        Channel?: new <T>() => { onmessage: (message: T) => void };
      };
    };
  }
}

export { hasDesktop } from "./desktop-detection";

export async function providerFeedbackPresented(operation: string): Promise<boolean> {
  const core = window.__TAURI__?.core;
  if (!core) throw new Error("Desktop feedback is unavailable.");
  const result: unknown = await core.invoke("plugin:desktop|feedback_provider_presented", {
    operation,
  });
  if (typeof result !== "boolean") throw new Error("Invalid provider feedback status.");
  return result;
}

async function invokeDesktop<T>(action: DesktopAction): Promise<T> {
  const core = window.__TAURI__?.core;
  if (!core) throw new Error("Desktop actions are unavailable in this browser.");
  return core.invoke<T>("plugin:desktop|action", { action });
}

export async function desktopAction(action: Exclude<DesktopAction, "status">): Promise<void> {
  await invokeDesktop(action);
}

export async function reportFrontendFailure(
  action: "uncaught-error" | "unhandled-rejection",
  diagnostic: FrontendDiagnostic,
): Promise<void> {
  const core = window.__TAURI__?.core;
  if (!core) throw new Error("Desktop actions are unavailable in this browser.");
  await core.invoke("plugin:desktop|action", { action, diagnostic });
}

export async function desktopStatus(): Promise<string[]> {
  const result = await invokeDesktop<unknown>("status");
  if (!Array.isArray(result) || !result.every((warning) => typeof warning === "string")) {
    throw new Error("Invalid desktop status.");
  }
  return result;
}

export async function desktopVersion(): Promise<string> {
  const core = window.__TAURI__?.core;
  if (!core) throw new Error("Desktop version is unavailable in this browser.");
  const result: unknown = await core.invoke("plugin:desktop|desktop_version");
  if (typeof result !== "string" || !result) throw new Error("Invalid desktop version.");
  return result;
}

export async function checkUpdates(
  includePrerelease?: boolean,
): Promise<
  | { status: "unsupported" }
  | { status: "no-update" }
  | { status: "available"; version: string; notes: string }
> {
  const core = window.__TAURI__?.core;
  if (!core) throw new Error("Desktop updates are unavailable in this browser.");
  const result: unknown = await core.invoke(
    "plugin:desktop|check_updates",
    includePrerelease === undefined ? undefined : { includePrerelease },
  );
  if (typeof result === "object" && result !== null && "status" in result) {
    if (result.status === "unsupported") return { status: "unsupported" };
    if (result.status === "no-update") return { status: "no-update" };
    if (
      result.status === "available" &&
      "version" in result &&
      typeof result.version === "string" &&
      result.version &&
      "notes" in result &&
      typeof result.notes === "string"
    )
      return { status: "available", version: result.version, notes: result.notes };
  }
  throw new Error("Invalid update check result.");
}

export async function downloadUpdate(): Promise<void> {
  const core = window.__TAURI__?.core;
  if (!core) throw new Error("Desktop updates are unavailable in this browser.");
  await core.invoke("plugin:desktop|download_update");
}

export async function installUpdate(): Promise<void> {
  const core = window.__TAURI__?.core;
  if (!core) throw new Error("Desktop updates are unavailable in this browser.");
  await core.invoke("plugin:desktop|install_update");
}

export async function openBrowserTaskManager(): Promise<void> {
  const core = window.__TAURI__?.core;
  if (!core) throw new Error("Desktop actions are unavailable in this browser.");
  await core.invoke("plugin:desktop|open_browser_task_manager");
}

export async function openProviderUrl(url: string): Promise<void> {
  const core = window.__TAURI__?.core;
  if (!core) {
    let target: URL;
    try {
      target = new URL(url);
    } catch {
      throw new Error("The provider URL is invalid.");
    }
    if (
      (target.protocol !== "http:" && target.protocol !== "https:") ||
      target.username ||
      target.password
    )
      throw new Error("The provider URL is invalid.");
    const link = document.createElement("a");
    link.href = target.href;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.click();
    return;
  }
  await core.invoke("plugin:desktop|open_provider_url", { url });
}

export async function desktopQuitDraftReply(
  requestId: string,
  error: string | null,
  attachments: { cwd: string; sessionFile: string; count: number }[],
  localDrafts?: number,
): Promise<void> {
  const core = window.__TAURI__?.core;
  if (!core) throw new Error("Desktop actions are unavailable in this browser.");
  await core.invoke("plugin:desktop|quit_draft_reply", {
    requestId,
    error,
    attachments,
    ...(localDrafts === undefined ? {} : { localDrafts }),
  });
}

async function chooseFolder(
  purpose: "working-directory" | "session-storage",
): Promise<string | null> {
  if (isRemoteMode()) throw new Error("Choose folders on the backend, not this computer.");
  const core = window.__TAURI__?.core;
  if (!core) throw new Error("Desktop actions are unavailable in this browser.");
  return core.invoke<string | null>("plugin:desktop|choose_folder", { purpose });
}

export function chooseWorkingDirectory(): Promise<string | null> {
  return chooseFolder("working-directory");
}

export function chooseSessionStorageFolder(): Promise<string | null> {
  return chooseFolder("session-storage");
}

export async function chooseSessionFile(
  purpose: "import" | "export-jsonl" | "export-html",
): Promise<string | null> {
  if (isRemoteMode()) throw new Error("Session files belong to the remote backend.");
  const core = window.__TAURI__?.core;
  if (!core) throw new Error("The session file picker is unavailable in this browser.");
  let result: unknown;
  try {
    result = await core.invoke("plugin:desktop|choose_session_file", { purpose });
  } catch (error) {
    if (typeof error === "string" && error) throw new Error(error);
    throw error;
  }
  if (result === null || (typeof result === "string" && result.length > 0)) return result;
  throw new Error("Invalid session file picker result.");
}

export type AttachmentFile = {
  path: string;
  size: number | null;
  sizeError: string | null;
};

function isAttachmentFile(item: unknown): item is AttachmentFile {
  if (typeof item !== "object" || item === null) return false;
  if (
    !("path" in item) ||
    typeof item.path !== "string" ||
    !item.path ||
    !("size" in item) ||
    !("sizeError" in item)
  )
    return false;
  return (
    (typeof item.size === "number" &&
      Number.isSafeInteger(item.size) &&
      item.size >= 0 &&
      item.sizeError === null) ||
    (item.size === null && typeof item.sizeError === "string" && item.sizeError.length > 0)
  );
}

export async function chooseAttachments(): Promise<AttachmentFile[] | null> {
  if (isRemoteMode()) throw new Error("Local attachments must be uploaded to the backend.");
  const core = window.__TAURI__?.core;
  if (!core) throw new Error("The attachment picker is unavailable in this browser.");
  let result: unknown;
  try {
    result = await core.invoke("plugin:desktop|choose_attachments");
  } catch (error) {
    if (typeof error === "string" && error) throw new Error(error);
    throw error;
  }
  if (result === null) return null;
  if (Array.isArray(result) && result.every(isAttachmentFile)) return result;
  throw new Error("Invalid file picker result.");
}

export type ClipboardFile = AttachmentFile & {
  digest: string | null;
  comparisonError: string | null;
};

function isClipboardFile(item: unknown): item is ClipboardFile {
  return (
    isAttachmentFile(item) &&
    "digest" in item &&
    (item.digest === null ||
      (typeof item.digest === "string" && /^[a-f0-9]{64}$/u.test(item.digest))) &&
    "comparisonError" in item &&
    (item.comparisonError === null ||
      (typeof item.comparisonError === "string" && item.comparisonError.length > 0))
  );
}

export async function clipboardFiles(names: string[]): Promise<ClipboardFile[]> {
  if (isRemoteMode()) throw new Error("Clipboard files must be uploaded to the backend.");
  const core = window.__TAURI__?.core;
  if (!core) throw new Error("Clipboard files are unavailable in this browser.");
  let result: unknown;
  try {
    result = await core.invoke("plugin:desktop|clipboard_files", { names });
  } catch (error) {
    if (typeof error === "string" && error) throw new Error(error);
    throw error;
  }
  if (Array.isArray(result) && result.every(isClipboardFile)) return result;
  throw new Error("Invalid clipboard file result.");
}

export async function beginDeletionDecision(): Promise<string> {
  if (isRemoteMode())
    throw new Error("Remote sessions cannot be deleted with the local Recycle Bin.");
  const core = window.__TAURI__?.core;
  if (!core) throw new Error("Session deletion is unavailable in this browser.");
  const decisionId = crypto.randomUUID();
  try {
    await core.invoke("plugin:desktop|begin_deletion_decision", { decisionId });
    return decisionId;
  } catch (failure) {
    const detail = failure instanceof Error ? failure.message : String(failure);
    try {
      await core.invoke("plugin:desktop|end_deletion_decision", { decisionId });
    } catch (release) {
      const releaseDetail = release instanceof Error ? release.message : String(release);
      throw new Error(
        `Cannot start session deletion: ${detail}. The decision may still be open, so Quit may wait. Reloading may release it, but in-memory attachments will be lost. Cannot confirm release: ${releaseDetail}`,
      );
    }
    throw new Error(`Cannot start session deletion: ${detail}. No session was deleted.`);
  }
}

export async function endDeletionDecision(decisionId: string): Promise<void> {
  const core = window.__TAURI__?.core;
  if (!core) throw new Error("Session deletion is unavailable in this browser.");
  try {
    await core.invoke("plugin:desktop|end_deletion_decision", { decisionId });
  } catch (failure) {
    const detail = failure instanceof Error ? failure.message : String(failure);
    throw new Error(`Cannot confirm the deletion decision was released: ${detail}`);
  }
}

export async function recycleSession(
  update: SessionDeletionTarget & { token?: string; decisionId?: string },
): Promise<{
  outcome: "recycled" | "permanently-deleted" | "canceled-or-aborted";
  warning?: string;
  cleanupError?: string;
}> {
  if (isRemoteMode())
    throw new Error("Remote sessions cannot be deleted with the local Recycle Bin.");
  const core = window.__TAURI__?.core;
  if (!core) throw new Error("The Recycle Bin is unavailable in this browser.");
  let result: unknown;
  try {
    result = await core.invoke("plugin:desktop|recycle_session", update);
  } catch (error) {
    if (typeof error === "string" && error) throw new Error(error);
    throw error;
  }
  if (
    typeof result === "object" &&
    result !== null &&
    "outcome" in result &&
    (result.outcome === "recycled" ||
      result.outcome === "permanently-deleted" ||
      result.outcome === "canceled-or-aborted") &&
    (!("warning" in result) ||
      (result.outcome !== "canceled-or-aborted" &&
        typeof result.warning === "string" &&
        result.warning.length > 0)) &&
    (!("cleanupError" in result) ||
      (typeof result.cleanupError === "string" && result.cleanupError.length > 0))
  ) {
    return {
      outcome: result.outcome,
      ...("warning" in result && typeof result.warning === "string"
        ? { warning: result.warning }
        : {}),
      ...("cleanupError" in result && typeof result.cleanupError === "string"
        ? { cleanupError: result.cleanupError }
        : {}),
    };
  }
  throw new Error("Windows did not report the session deletion outcome.");
}
