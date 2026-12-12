import { useCallback, useEffect, useRef, useState } from "react";
import { desktopVersion, hasDesktop } from "../../platform/platform";

export function useUpdateVersions(desktopAvailable: boolean) {
  const [version, setVersion] = useState<string>();
  const [error, setError] = useState("");
  const initialBackendVersion = useRef<string>(undefined);
  const [browserReloadNeeded, setBrowserReloadNeeded] = useState(false);

  useEffect(() => {
    if (!desktopAvailable) return;
    let active = true;
    void desktopVersion().then(
      (next) => {
        if (active) setVersion(next);
      },
      (failure: unknown) => {
        if (active) setError(failure instanceof Error ? failure.message : String(failure));
      },
    );
    return () => {
      active = false;
    };
  }, [desktopAvailable]);

  const observeBackend = useCallback((next: string) => {
    if (hasDesktop()) return;
    if (initialBackendVersion.current === undefined) initialBackendVersion.current = next;
    else if (initialBackendVersion.current !== next) setBrowserReloadNeeded(true);
  }, []);

  return { version, error, browserReloadNeeded, observeBackend };
}
