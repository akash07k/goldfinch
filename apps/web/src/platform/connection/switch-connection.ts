import {
  loadConnectionSettings,
  saveConnectionSettings,
  type ConnectionSettings,
  type ConnectionTarget,
} from "./connection-settings";

export async function switchConnection(
  client: "desktop" | "browser",
  fallback: ConnectionTarget,
  settings: ConnectionSettings,
  target: ConnectionTarget,
) {
  if (client === "browser" && target.mode !== "remote")
    throw new Error("A browser must select a remote backend.");
  const previous = loadConnectionSettings(client, fallback);
  const core = client === "desktop" ? window.__TAURI__?.core : undefined;
  if (client === "desktop" && !core) throw new Error("Desktop switching is unavailable.");
  if (core && target.mode === "local") await core.invoke("plugin:desktop|prepare_local_backend");
  const saved = saveConnectionSettings(client, { ...settings, target });
  try {
    if (core) {
      await core.invoke("plugin:desktop|select_connection", { connection: saved.target });
    } else {
      window.location.reload();
    }
  } catch (failure) {
    try {
      saveConnectionSettings(client, previous);
    } catch (restore) {
      throw new Error(
        `Cannot switch backends: ${String(failure)}. Cannot restore the previous saved connection: ${String(restore)}`,
        { cause: failure },
      );
    }
    throw failure;
  }
}
