import { useEffect } from "react";
import { hasDesktop } from "./desktop-detection";
import { isBackendSwitchSettled } from "./quit-draft";

export function useBrowserLeaveWarning(enabled: boolean) {
  useEffect(() => {
    if (!enabled || hasDesktop()) return;
    const warn = (event: BeforeUnloadEvent) => {
      if (isBackendSwitchSettled()) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [enabled]);
}
