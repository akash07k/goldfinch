import { foregroundHistoryBarrier } from "./foreground-history";

export function installGlobalRepeat() {
  const core = window.__TAURI__?.core;
  if (!core) throw new Error("Desktop feedback is unavailable.");
  const listener = (event: Event) => {
    const request: unknown = (event as CustomEvent<unknown>).detail;
    if (typeof request !== "string" || !/^[1-9]\d{0,19}$/u.test(request)) return;
    void (async () => {
      while (true) {
        let identity: { document: string; sequence: string } | undefined;
        try {
          identity = await foregroundHistoryBarrier();
        } catch {
          identity = undefined;
        }
        const complete: unknown = await core.invoke("plugin:desktop|feedback_repeat_reply", {
          request,
          document: identity?.document ?? null,
          sequence: identity?.sequence ?? null,
        });
        if (typeof complete !== "boolean") throw new Error("Invalid repeat response.");
        if (complete) return;
      }
    })().catch((error: unknown) => console.error("Cannot coordinate announcement repeat.", error));
  };
  window.addEventListener("goldfinch:repeat-history", listener);
  return () => window.removeEventListener("goldfinch:repeat-history", listener);
}
