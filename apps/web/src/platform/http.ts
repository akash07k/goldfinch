export class HttpError extends Error {
  readonly status: number;
  readonly code: string | undefined;

  constructor(message: string, status: number, code: string | undefined) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

let remote = false;
let controller: string | undefined;
let browserTarget: string | Error | undefined;
let ownerVersion = 0;

export function setRemoteMode(enabled: boolean, target?: string | Error) {
  ownerVersion++;
  remote = enabled;
  controller = undefined;
  browserTarget = target;
}

export function isRemoteMode() {
  return remote;
}

export function activeBrowserBackend() {
  return typeof browserTarget === "string" ? browserTarget : undefined;
}

export function setRemoteController(id: string | undefined) {
  if (controller !== id) ownerVersion++;
  controller = id;
}

export function captureRequestOwner() {
  const expectedVersion = ownerVersion;
  return () => ownerVersion === expectedVersion && (!remote || controller !== undefined);
}

function errorDetails(value: unknown): { message?: string; code?: string } {
  if (typeof value !== "object" || value === null || !("error" in value)) return {};
  const error = value.error;
  if (typeof error !== "object" || error === null) return {};
  return {
    message: "message" in error && typeof error.message === "string" ? error.message : undefined,
    code: "code" in error && typeof error.code === "string" ? error.code : undefined,
  };
}

export function apiUrl(path: string): string {
  if (typeof location === "undefined") return path;
  if (location.origin !== "http://tauri.localhost") {
    if (remote && browserTarget instanceof Error) throw browserTarget;
    if (remote && browserTarget && browserTarget !== location.origin)
      return `${browserTarget}${path}`;
    return path;
  }
  const endpoint = new URLSearchParams(location.search).get("backend");
  if (remote && endpoint) {
    try {
      const url = new URL(endpoint);
      if (
        (url.protocol === "http:" || url.protocol === "https:") &&
        !url.username &&
        !url.password &&
        !url.href.includes("?") &&
        !url.href.includes("#")
      ) {
        return `${url.href.replace(/\/+$/u, "")}${path}`;
      }
    } catch {
      throw new Error("The remote backend endpoint is invalid.");
    }
    throw new Error("The remote backend endpoint is invalid.");
  }
  const match = endpoint?.match(/^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})$/u);
  if (!endpoint || !match || Number(match[1]) > 65535) {
    throw new Error("The backend endpoint is missing or invalid.");
  }
  return `${endpoint}${path}`;
}

export async function requestJson(path: string, failure: string, options?: RequestInit) {
  if (remote) {
    if (!controller) throw new Error("The remote backend is not connected.");
    const headers = new Headers(options?.headers);
    headers.set("x-goldfinch-controller", controller);
    options = { ...options, headers, credentials: "include" };
  }
  return readJson(apiUrl(path), failure, options);
}

async function readJson(url: string, failure: string, options?: RequestInit) {
  const response = await fetch(url, options);
  if (!response.ok) {
    const body: unknown = await response.json().catch(() => undefined);
    const detail = errorDetails(body);
    throw new HttpError(
      detail.message ?? `${failure} (HTTP ${response.status}).`,
      response.status,
      detail.code,
    );
  }
  const body: unknown = await response.json();
  return body;
}

export function postJson(value: unknown): RequestInit {
  return {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(value),
  };
}
