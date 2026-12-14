export function ForegroundLiveRegion({ scope }: { scope: "root" | "dialog" }) {
  return (
    <span
      data-foreground-announcer={scope}
      className="sr-only"
      aria-live="polite"
      aria-atomic="true"
    />
  );
}

export function ForegroundSupportNotice({ nativeFeedback }: { nativeFeedback: boolean }) {
  if ("ariaNotify" in document && typeof document.ariaNotify === "function") return null;
  return (
    <p>
      This browser or WebView does not support ariaNotify. Goldfinch uses a live region for
      foreground announcements. Update your browser or WebView runtime for ariaNotify.{" "}
      {nativeFeedback && "Local desktop conversation feedback can still use native speech."}
    </p>
  );
}
