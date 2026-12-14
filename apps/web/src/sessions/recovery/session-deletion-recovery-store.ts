import { useState } from "react";
import { apiUrl } from "../../platform/http";
import type { DeletionTarget } from "./session-delete";

const storageKey = "goldfinch.session-deletion-cleanup";
type Recovery = { endpoint: string; token: string; target: DeletionTarget; unsaved: boolean };

export function recoveryEndpoint() {
  return new URL(apiUrl("/api/conversation/deletion"), location.href).href;
}

function readRecovery(): Recovery | undefined {
  const raw = sessionStorage.getItem(storageKey);
  if (!raw) return;
  const value: unknown = JSON.parse(raw);
  if (
    typeof value !== "object" ||
    value === null ||
    !("endpoint" in value) ||
    typeof value.endpoint !== "string" ||
    !("token" in value) ||
    typeof value.token !== "string" ||
    !value.token ||
    !("unsaved" in value) ||
    typeof value.unsaved !== "boolean" ||
    !("target" in value) ||
    typeof value.target !== "object" ||
    value.target === null ||
    !("cwd" in value.target) ||
    typeof value.target.cwd !== "string" ||
    !("sessionFile" in value.target) ||
    typeof value.target.sessionFile !== "string" ||
    !("sessionId" in value.target) ||
    typeof value.target.sessionId !== "string" ||
    !("label" in value.target) ||
    typeof value.target.label !== "string"
  )
    throw new Error("The saved session deletion recovery record is invalid.");
  return {
    endpoint: value.endpoint,
    token: value.token,
    unsaved: value.unsaved,
    target: {
      cwd: value.target.cwd,
      sessionFile: value.target.sessionFile,
      sessionId: value.target.sessionId,
      label: value.target.label,
    },
  };
}

export function recoveryError(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

export function useSessionDeletionRecovery() {
  const [state, setState] = useState<{ record?: Recovery; error?: string }>(() => {
    try {
      return { record: readRecovery() };
    } catch (error) {
      return { error: recoveryError(error) };
    }
  });

  function save(target: DeletionTarget, token: string, unsaved: boolean) {
    if (readRecovery()) throw new Error("Review the pending session deletion cleanup first.");
    const record = { endpoint: recoveryEndpoint(), token, target, unsaved };
    sessionStorage.setItem(storageKey, JSON.stringify(record));
    setState({ record });
  }

  function clear(token: string) {
    const saved = readRecovery();
    if (saved && saved.token !== token)
      throw new Error("The saved session deletion recovery record changed.");
    sessionStorage.removeItem(storageKey);
    setState({});
  }

  function forgetInvalid() {
    sessionStorage.removeItem(storageKey);
    setState({});
  }

  return { ...state, save, clear, forgetInvalid };
}
