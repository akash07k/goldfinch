import { useEffect } from "react";
import { desktopAction, hasDesktop } from "./platform";

export function useQuitShortcut(setError: (message: string) => void) {
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (
        event.key.toLowerCase() !== "x" ||
        !event.ctrlKey ||
        !event.altKey ||
        event.shiftKey ||
        event.metaKey ||
        event.repeat ||
        event.isComposing ||
        event.keyCode === 229 ||
        event.defaultPrevented ||
        !document.hasFocus() ||
        !hasDesktop()
      )
        return;
      event.preventDefault();
      setError("");
      void desktopAction("quit").catch((error: unknown) =>
        setError(
          error instanceof Error
            ? error.message
            : typeof error === "string" && error
              ? error
              : "Cannot quit.",
        ),
      );
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [setError]);
}
