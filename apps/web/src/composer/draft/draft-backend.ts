import { activeBrowserBackend, apiUrl, isRemoteMode } from "../../platform/http";

export function draftBackend() {
  if (!isRemoteMode()) return "local";
  const endpoint = activeBrowserBackend() ?? apiUrl("");
  if (!endpoint) throw new Error("The current backend address is unavailable.");
  return `remote:${endpoint.replace(/\/+$/u, "")}`;
}
