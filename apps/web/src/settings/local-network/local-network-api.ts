import {
  validateLocalNetworkStatus,
  type LocalNetworkSettings,
  type LocalNetworkStatus,
} from "contracts";
import { isRemoteMode, postJson, requestJson } from "../../platform/http";

function requireLocal() {
  if (isRemoteMode()) throw new Error("Select Local to manage its network access.");
}

export async function loadLocalNetwork(): Promise<LocalNetworkStatus> {
  requireLocal();
  return validateLocalNetworkStatus(
    await requestJson("/api/local-network", "Cannot read Local network access"),
  );
}

export async function saveLocalNetwork(
  preference: LocalNetworkSettings,
): Promise<LocalNetworkStatus> {
  requireLocal();
  return validateLocalNetworkStatus(
    await requestJson(
      "/api/local-network",
      "Cannot change Local network access",
      postJson(preference),
    ),
  );
}
