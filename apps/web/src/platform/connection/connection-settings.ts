export type ConnectionTarget = { mode: "local" } | { mode: "remote"; endpoint: string };
export type SavedConnection = { name: string; endpoint: string };
export type ConnectionSettings = { target: ConnectionTarget; connections: SavedConnection[] };

const keys = {
  desktop: "goldfinch.desktop.connection",
  browser: "goldfinch.browser.connection",
};
const browserTargetKey = "goldfinch.browser.target";

function validateTarget(value: unknown): ConnectionTarget {
  if (typeof value !== "object" || value === null || !("mode" in value)) {
    throw new Error("The connection settings are invalid.");
  }
  if (value.mode === "local") return { mode: "local" };
  if (value.mode !== "remote" || !("endpoint" in value) || typeof value.endpoint !== "string") {
    throw new Error("The connection settings are invalid.");
  }
  return { mode: "remote", endpoint: validateEndpoint(value.endpoint) };
}

function validateEndpoint(endpoint: string): string {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw new Error("Enter a valid HTTP or HTTPS backend address.");
  }
  if (
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    url.username ||
    url.password ||
    url.href.includes("?") ||
    url.href.includes("#")
  ) {
    throw new Error(
      "Enter an HTTP or HTTPS backend address without credentials, query or fragment.",
    );
  }
  return url.href.replace(/\/+$/u, "");
}

function validateSettings(value: unknown): ConnectionSettings {
  if (typeof value !== "object" || value === null || !("mode" in value)) {
    throw new Error("The connection settings are invalid.");
  }
  const allowed =
    value.mode === "remote" ? ["mode", "endpoint", "connections"] : ["mode", "connections"];
  if (Object.keys(value).some((key) => !allowed.includes(key))) {
    throw new Error("The connection settings are invalid.");
  }
  const target = validateTarget(value);
  const entries = "connections" in value ? value.connections : [];
  if (!Array.isArray(entries)) throw new Error("The saved connection list is invalid.");
  const connections: SavedConnection[] = [];
  for (const entry of entries) {
    if (
      typeof entry !== "object" ||
      entry === null ||
      Object.keys(entry).length !== 2 ||
      !("name" in entry) ||
      typeof entry.name !== "string" ||
      !entry.name.trim() ||
      !("endpoint" in entry) ||
      typeof entry.endpoint !== "string"
    ) {
      throw new Error("A saved connection is invalid.");
    }
    const endpoint = validateEndpoint(entry.endpoint);
    if (connections.some((connection) => connection.endpoint === endpoint)) {
      throw new Error("Each saved backend address must be unique.");
    }
    connections.push({ name: entry.name.trim(), endpoint });
  }
  return { target, connections };
}

export function loadConnectionSettings(
  client: "desktop" | "browser",
  fallback: ConnectionTarget,
): ConnectionSettings {
  const contents = localStorage.getItem(keys[client]);
  let settings: ConnectionSettings = { target: validateTarget(fallback), connections: [] };
  let value: unknown;
  if (contents !== null) {
    try {
      value = JSON.parse(contents);
    } catch {
      throw new Error("The connection settings are invalid.");
    }
    settings = validateSettings(value);
  }
  if (client === "browser") {
    const target = sessionStorage.getItem(browserTargetKey);
    if (target === null) {
      sessionStorage.setItem(browserTargetKey, JSON.stringify(settings.target));
    } else {
      try {
        value = JSON.parse(target);
      } catch {
        throw new Error("The connection settings are invalid.");
      }
      settings.target = validateTarget(value);
    }
  }
  return settings;
}

export function saveConnectionSettings(client: "desktop" | "browser", value: ConnectionSettings) {
  const validated = validateSettings({ ...value.target, connections: value.connections });
  localStorage.setItem(
    keys[client],
    JSON.stringify({
      ...validated.target,
      ...(validated.connections.length ? { connections: validated.connections } : {}),
    }),
  );
  if (client === "browser")
    sessionStorage.setItem(browserTargetKey, JSON.stringify(validated.target));
  return validated;
}

export function browserConnectionTarget(origin: string): string {
  const { target } = loadConnectionSettings("browser", { mode: "remote", endpoint: origin });
  if (target.mode !== "remote") throw new Error("A browser must select a remote backend.");
  return target.endpoint;
}

export function loadDesktopConnection(): ConnectionTarget {
  return loadConnectionSettings("desktop", { mode: "local" }).target;
}

export function saveDesktopConnection(target: ConnectionTarget) {
  const validated = validateTarget(target);
  const current = loadConnectionSettings("desktop", { mode: "local" });
  return saveConnectionSettings("desktop", { ...current, target: validated }).target;
}
