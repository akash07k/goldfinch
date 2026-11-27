import type { ProviderSetupState } from "contracts";

type Status = ProviderSetupState["providers"][number]["status"];
type Provider = ProviderSetupState["providers"][number];

export function hasStoredCredential(provider: Provider | undefined) {
  return Boolean(provider && (provider.hasStoredCredential ?? provider.status.source === "stored"));
}

export function providerStatus(status: Status) {
  if (!status.configured)
    return status.source === "stored"
      ? "The stored credential status could not be confirmed (auth.json)."
      : "Not configured.";
  const source =
    status.source === "stored"
      ? "auth.json"
      : status.source === "environment"
        ? `environment${status.label ? ` (${status.label})` : ""}`
        : status.source === "models_json_key"
          ? "models.json"
          : status.source === "models_json_command"
            ? "models.json command"
            : status.source === "fallback"
              ? "provider fallback"
              : status.source || "unknown source";
  return `Configured: ${source}.`;
}
