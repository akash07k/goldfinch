import type { LocalNetworkSettings, LocalNetworkStatus } from "contracts";

export function createLocalNetwork(options: {
  settings: () => LocalNetworkSettings;
  save: (value: LocalNetworkSettings) => Promise<void>;
  enable: (port: number) => Promise<void>;
  disable: () => Promise<void>;
  addresses: (port: number) => string[];
  connected: () => number;
  onChange?: (status: Pick<LocalNetworkStatus, "active" | "error">) => void;
}) {
  let activePort: number | undefined;
  let error: string | undefined;
  let busy = false;

  async function apply(preference: LocalNetworkSettings, persist: boolean) {
    if (busy) throw new Error("Local network access is already changing.");
    busy = true;
    try {
      if (persist) await options.save(preference);
      if (activePort !== undefined && (!preference.enabled || activePort !== preference.port)) {
        await options.disable();
        activePort = undefined;
      }
      if (preference.enabled && activePort === undefined) {
        await options.enable(preference.port);
        activePort = preference.port;
      }
      error = undefined;
    } catch (failure) {
      error =
        (failure instanceof Error ? failure.message : String(failure)) ||
        "Network access could not be changed.";
      throw failure;
    } finally {
      busy = false;
      options.onChange?.({ active: activePort !== undefined, ...(error && { error }) });
    }
  }

  return {
    status(): LocalNetworkStatus {
      return {
        preference: options.settings(),
        active: activePort !== undefined,
        urls: activePort === undefined ? [] : options.addresses(activePort),
        connected: activePort === undefined ? 0 : options.connected(),
        ...(error && { error }),
      };
    },
    update: (preference: LocalNetworkSettings) => apply(preference, true),
    restore: () => apply(options.settings(), false),
  };
}
