import { useState } from "react";
import { Button } from "@/components/ui/button";
import { announceForeground } from "../../feedback/foreground-announcement";
import { toastForeground } from "../../feedback/foreground-toast";

export function ProxySignIn({ disabled }: { disabled: boolean }) {
  const [opening, setOpening] = useState(false);
  const [notice, setNotice] = useState("");

  async function open() {
    const core = window.__TAURI__?.core;
    if (!core) {
      toastForeground("Desktop sign-in is unavailable.", "error");
      return;
    }
    setOpening(true);
    try {
      await core.invoke("plugin:desktop|open_proxy_sign_in");
      const message =
        "Sign in in the new window, then close it. Reconnection may take a few seconds. Some providers or browser policies may prevent sign-in.";
      setNotice(message);
      announceForeground(message);
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : String(failure);
      setNotice(message);
      toastForeground(message, "error");
    } finally {
      setOpening(false);
    }
  }

  return (
    <>
      <Button
        type="button"
        variant="outline"
        disabled={disabled || opening}
        onClick={() => void open()}
      >
        Sign in to current backend
      </Button>
      {notice && <p>{notice}</p>}
    </>
  );
}
