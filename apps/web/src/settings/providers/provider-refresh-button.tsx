import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { toastForeground } from "../../feedback/foreground-toast";
import { sendProviderAction } from "./provider-api";
import { providerFailureText } from "./provider-failure-text";

export function ProviderRefreshButton({
  disabled = false,
  working = false,
  catalog = "providers",
  onPendingChange,
  onSuccess,
  onFailure,
}: {
  disabled?: boolean;
  working?: boolean;
  catalog?: "providers" | "llama";
  onPendingChange?: (pending: boolean) => void;
  onSuccess?: () => void;
  onFailure?: (message: string) => void;
}) {
  const [refreshing, setRefreshing] = useState(false);
  const pending = useRef(false);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  async function refresh() {
    if (pending.current) return;
    pending.current = true;
    setRefreshing(true);
    onPendingChange?.(true);
    if (working)
      toastForeground("Provider refresh queued until the current operation finishes.", "info");
    try {
      const result = await sendProviderAction(
        catalog === "llama"
          ? { type: "refresh-llama" }
          : { type: "refresh", waitForCompletion: true },
      );
      if (catalog === "providers" && result !== "complete")
        throw new Error("Provider refresh did not complete.");
      if (alive.current) onSuccess?.();
      toastForeground(
        catalog === "llama" ? "llama.cpp models refreshed." : "Providers refreshed.",
        "success",
      );
    } catch (error) {
      const message = providerFailureText(
        error,
        catalog === "llama"
          ? "Cannot refresh llama.cpp models. Check its setup, server, and Pi offline settings."
          : "Cannot refresh Pi provider configuration. Try again.",
      );
      if (alive.current) onFailure?.(message);
      toastForeground(message, "error");
    } finally {
      pending.current = false;
      if (alive.current) setRefreshing(false);
      onPendingChange?.(false);
    }
  }

  return (
    <Button
      type="button"
      variant="outline"
      disabled={disabled || refreshing}
      onClick={() => void refresh()}
    >
      {catalog === "llama" ? "Refresh llama.cpp models" : "Refresh providers"}
    </Button>
  );
}
