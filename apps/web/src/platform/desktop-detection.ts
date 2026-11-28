export function hasDesktop(): boolean {
  return typeof window.__TAURI__?.core.invoke === "function";
}
