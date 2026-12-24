import { useEffect, useRef, useState } from "react";
import type { FeedbackSettings, ProviderSetupState } from "contracts";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { announceForeground } from "../../feedback/foreground-announcement";
import { toastForeground } from "../../feedback/foreground-toast";
import { ConfiguredProviders } from "./configured-providers";
import { loadProviderSetup, sendProviderAction } from "./provider-api";
import { providerFailureText } from "./provider-failure-text";
import { ProviderRefreshButton } from "./provider-refresh-button";
import { ProviderSetupDialog } from "./provider-setup-dialog";
import { ProviderDefaultsDialog } from "./defaults/provider-defaults-dialog";

export function ProviderSettings({
  feedback,
  sessionId,
  available,
  desktopAvailable,
  automaticCatalogRefresh = true,
  saveAutomaticCatalogRefresh,
}: {
  feedback?: FeedbackSettings;
  sessionId?: string;
  available: boolean;
  desktopAvailable: boolean;
  automaticCatalogRefresh?: boolean;
  saveAutomaticCatalogRefresh?: (enabled: boolean) => Promise<void>;
}) {
  const [state, setState] = useState<ProviderSetupState>();
  const [error, setError] = useState("");
  const [refreshError, setRefreshError] = useState("");
  const [pendingAutomatic, setPendingAutomatic] = useState<boolean>();
  const savingAutomatic = pendingAutomatic !== undefined;
  const [automaticError, setAutomaticError] = useState("");
  const manager = useRef<{ open: (provider?: string) => boolean }>(null);

  useEffect(() => {
    let active = true;
    let loadFailed = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const next = await loadProviderSetup();
        if (active) {
          setState(next);
          setError("");
          loadFailed = false;
        }
      } catch {
        if (active) {
          setError("Cannot load providers. Retrying.");
          if (!loadFailed)
            loadFailed = toastForeground("Cannot load providers. Retrying.", "error");
        }
      }
      if (active) timer = setTimeout(() => void poll(), 1000);
    }
    async function open() {
      try {
        await sendProviderAction({ type: "refresh" });
        if (active) {
          setRefreshError("");
        }
      } catch (error) {
        if (active) {
          const message = providerFailureText(error, "Cannot refresh Pi provider configuration.");
          setRefreshError(message);
          toastForeground(message, "error");
        }
      }
      if (active) void poll();
    }
    void open();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, []);

  return (
    <>
      <Field>
        <FieldLabel htmlFor="automatic-catalog-refresh">
          Automatically refresh provider catalogs
        </FieldLabel>
        <input
          id="automatic-catalog-refresh"
          type="checkbox"
          checked={pendingAutomatic ?? automaticCatalogRefresh}
          disabled={!available || !saveAutomaticCatalogRefresh}
          aria-disabled={savingAutomatic || undefined}
          aria-describedby={
            automaticError
              ? "automatic-refresh-help automatic-refresh-error"
              : "automatic-refresh-help"
          }
          onChange={(event) => {
            if (!saveAutomaticCatalogRefresh || savingAutomatic) return;
            const enabled = event.currentTarget.checked;
            setPendingAutomatic(enabled);
            setAutomaticError("");
            void saveAutomaticCatalogRefresh(enabled)
              .then(() =>
                announceForeground(`Automatic catalog refresh ${enabled ? "on" : "off"}.`),
              )
              .catch((error: unknown) => {
                const message = `Cannot save automatic catalog refresh setting${
                  error instanceof Error && error.message ? `: ${error.message}` : "."
                }`;
                setAutomaticError(message);
                toastForeground(message, "error");
              })
              .finally(() => setPendingAutomatic(undefined));
          }}
        />
        <FieldDescription id="automatic-refresh-help">
          Applies to newly opened conversations. PI_OFFLINE disables automatic refresh.
        </FieldDescription>
      </Field>
      {automaticError && <p id="automatic-refresh-error">{automaticError}</p>}
      {refreshError && <p>{refreshError}</p>}
      <ProviderRefreshButton
        working={state?.flow?.status === "working"}
        onSuccess={() => setRefreshError("")}
        onFailure={setRefreshError}
      />
      {error && <p>{error}</p>}
      {state?.configurationError && <p>{state.configurationError}</p>}
      {!state && !error && <p>Loading providers...</p>}
      {state && <ConfiguredProviders state={state} manage={(id) => manager.current?.open(id)} />}
      <ProviderSetupDialog controlRef={manager} feedback={feedback} nested />
      <ProviderDefaultsDialog
        sessionId={sessionId}
        available={available}
        desktopAvailable={desktopAvailable}
      />
    </>
  );
}
