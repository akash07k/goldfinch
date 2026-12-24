import { useEffect, useRef, useState } from "react";
import type { LocalNetworkSettings, LocalNetworkStatus } from "contracts";
import { toastForeground } from "../../feedback/foreground-toast";
import { announceForeground } from "../../feedback/foreground-announcement";
import { captureRequestOwner } from "../../platform/http";
import { loadLocalNetwork, saveLocalNetwork } from "./local-network-api";

function detail(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

export function useLocalNetwork(available: boolean) {
  const [result, setResult] = useState<{
    status?: LocalNetworkStatus;
    error: string;
    ownsRequest: () => boolean;
  }>();
  const [pending, setPending] = useState<(() => boolean) | null>(null);
  const [revision, setRevision] = useState(0);
  const generation = useRef(0);
  const inFlight = useRef(false);
  const retried = useRef(false);
  const saves = useRef(0);
  const current = available && result?.ownsRequest() ? result : undefined;
  const saving = available && Boolean(pending?.());

  useEffect(() => {
    const currentGeneration = generation;
    const requestGeneration = ++currentGeneration.current;
    inFlight.current = false;
    if (!available) return;
    const ownsRequest = captureRequestOwner();
    void loadLocalNetwork().then(
      (value) => {
        if (currentGeneration.current === requestGeneration && ownsRequest()) {
          setResult({ status: value, error: "", ownsRequest });
          if (value.error) toastForeground(`Local network access: ${value.error}`, "error");
          else if (retried.current)
            announceForeground(`Local network access ${value.active ? "enabled" : "disabled"}.`);
          retried.current = false;
        }
      },
      (failure: unknown) => {
        if (currentGeneration.current === requestGeneration && ownsRequest()) {
          retried.current = false;
          setResult({ error: detail(failure), ownsRequest });
          toastForeground(`Local network access: ${detail(failure)}`, "error");
        }
      },
    );
    return () => {
      currentGeneration.current++;
    };
  }, [available, revision]);

  async function save(preference: LocalNetworkSettings) {
    if (!available || inFlight.current) return;
    const requestGeneration = generation.current;
    const ownsRequest = captureRequestOwner();
    const valid = () => generation.current === requestGeneration && ownsRequest();
    inFlight.current = true;
    saves.current++;
    setPending(() => valid);
    try {
      const value = await saveLocalNetwork(preference);
      if (valid()) {
        const confirmed =
          !value.error &&
          value.active === preference.enabled &&
          value.preference.enabled === preference.enabled &&
          value.preference.port === preference.port;
        const message = value.error || "The requested network state was not confirmed.";
        setResult({ status: value, error: confirmed ? "" : message, ownsRequest });
        if (!confirmed) toastForeground(`Local network access: ${message}`, "error");
        else
          announceForeground(
            !preference.enabled
              ? "Local network access disabled."
              : current?.status?.active
                ? `Local network port changed to ${preference.port}.`
                : `Local network access enabled on port ${preference.port}.`,
          );
      }
    } catch (failure) {
      let message = detail(failure);
      let status: LocalNetworkStatus | undefined;
      try {
        status = await loadLocalNetwork();
      } catch (refreshFailure) {
        message += ` Cannot refresh the network status: ${detail(refreshFailure)}`;
      }
      if (valid()) {
        setResult({ status, error: message, ownsRequest });
        toastForeground(`Local network access: ${message}`, "error");
      }
    } finally {
      if (valid()) {
        inFlight.current = false;
        setPending(null);
      }
    }
  }

  // Silently updates the connected client count; failures keep the shown status.
  async function reload() {
    if (!available || inFlight.current) return;
    const requestGeneration = generation.current;
    const savesBefore = saves.current;
    const ownsRequest = captureRequestOwner();
    try {
      const status = await loadLocalNetwork();
      if (
        generation.current === requestGeneration &&
        saves.current === savesBefore &&
        ownsRequest()
      )
        setResult((previous) => ({ status, error: previous?.error ?? "", ownsRequest }));
    } catch {
      return;
    }
  }

  return {
    status: current?.status,
    error: current?.error ?? "",
    saving,
    save,
    reload,
    refresh: () => {
      retried.current = true;
      setRevision((value) => value + 1);
    },
  };
}
