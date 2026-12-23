declare global {
  interface Window {
    __TAURI__?: {
      core: {
        invoke<T>(command: string, args?: Record<string, unknown>): Promise<T>;
        Channel?: new <T>() => { onmessage: (message: T) => void };
      };
    };
  }
}

export function hasDesktop(): boolean {
  return typeof window.__TAURI__?.core.invoke === "function";
}
