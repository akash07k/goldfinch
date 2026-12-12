import { useEffect, useState } from "react";
import { desktopAction, hasDesktop } from "./platform";

export function useDesktopAvailability() {
  const [desktop, setDesktop] = useState<"checking" | "available" | "unavailable">("checking");
  const [desktopError, setDesktopError] = useState("");

  useEffect(() => {
    let active = true;
    void desktopAction("probe").then(
      () => {
        if (active) setDesktop("available");
      },
      (error: unknown) => {
        if (active) {
          setDesktop("unavailable");
          if (hasDesktop())
            setDesktopError(error instanceof Error ? error.message : "Desktop connection failed.");
        }
      },
    );
    return () => {
      active = false;
    };
  }, []);

  return { desktop, desktopError, setDesktopError };
}
