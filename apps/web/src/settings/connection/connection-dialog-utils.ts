import type { ConnectionTarget } from "../../platform/connection/connection-settings";
import { activeBrowserBackend, isRemoteMode } from "../../platform/http";
import type { AttachmentDraft } from "../../platform/quit-draft";

export type SwitchWarning = { attachments: AttachmentDraft[]; unsavedDrafts: string[] };

export function currentFallback(client: "desktop" | "browser"): ConnectionTarget {
  if (client === "browser")
    return { mode: "remote", endpoint: activeBrowserBackend() ?? window.location.origin };
  if (!isRemoteMode()) return { mode: "local" };
  const endpoint = new URLSearchParams(window.location.search).get("backend");
  if (!endpoint) throw new Error("The current backend address is unavailable.");
  return { mode: "remote", endpoint };
}

export function targetValue(target: ConnectionTarget) {
  return target.mode === "local" ? "local" : target.endpoint;
}

export function isAddressError(message: string) {
  return (
    (message.startsWith("Enter ") && message !== "Enter a connection name.") ||
    message === "Each saved backend address must be unique."
  );
}
