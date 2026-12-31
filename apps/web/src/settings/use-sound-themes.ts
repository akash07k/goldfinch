import { useEffect, useState } from "react";
import { toastForeground } from "../feedback/foreground-toast";
import { loadSoundThemes } from "./settings-api";

export function useSoundThemes(available: boolean) {
  const [themes, setThemes] = useState<string[]>();
  const [themeError, setThemeError] = useState("");

  useEffect(() => {
    if (!available) return;
    let active = true;
    void loadSoundThemes().then(
      (result) => {
        if (active) {
          setThemes(result);
          setThemeError("");
        }
      },
      (error: unknown) => {
        if (active) {
          const message = error instanceof Error ? error.message : "Cannot discover sound themes.";
          setThemes(undefined);
          setThemeError(message);
          toastForeground(`Sound themes: ${message}`, "error");
        }
      },
    );
    return () => {
      active = false;
    };
  }, [available]);

  return { themes, themeError };
}
