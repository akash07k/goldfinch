import { apiUrl, setRemoteController } from "../http";

const retryDelay = 5_000;
const heartbeatDelay = 10_000;
const requestTimeout = 10_000;

async function post(path: string, id?: string, keepalive = false) {
  const headers = id ? { "x-goldfinch-controller": id } : undefined;
  return fetch(apiUrl(path), {
    method: "POST",
    headers,
    credentials: "include",
    keepalive,
    signal: AbortSignal.timeout(requestTimeout),
  });
}

export function connectRemoteController(
  onReady: (id: string) => void,
  onLost: (message?: string) => void,
) {
  let stopped = false;
  let active: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  async function release(id: string) {
    try {
      const response = await post("/api/controller/release", id, true);
      if (!response.ok && response.status !== 409) {
        throw new Error(`HTTP ${response.status}`);
      }
    } catch (error) {
      console.error(
        "Cannot release the remote controller; pending work may delay reconnection.",
        error,
      );
    }
  }

  function retry() {
    if (!stopped) timer = setTimeout(() => void acquire(), retryDelay);
  }

  function disconnect(message?: string) {
    if (!active || stopped) return;
    const id = active;
    active = undefined;
    setRemoteController(undefined);
    clearTimeout(timer);
    onLost(message);
    void release(id);
    retry();
  }

  async function heartbeat(id: string) {
    try {
      const response = await post("/api/controller/heartbeat", id);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      if (active === id && !stopped) timer = setTimeout(() => void heartbeat(id), heartbeatDelay);
    } catch {
      if (active === id) disconnect("The remote backend connection was lost.");
    }
  }

  async function acquire() {
    try {
      const response = await post("/api/controller");
      if (response.status === 401 || response.status === 403)
        throw new Error(
          `Backend access was refused (HTTP ${response.status}). Check proxy sign-in and allowed browser origins.`,
        );
      if (!response.ok) throw new Error(`Cannot connect to the backend (HTTP ${response.status}).`);
      let value: unknown;
      try {
        value = await response.json();
      } catch {
        throw new Error(
          "The backend did not return a controller. A proxy may require sign-in; sign in and reconnect.",
        );
      }
      if (
        typeof value !== "object" ||
        value === null ||
        !("id" in value) ||
        typeof value.id !== "string" ||
        !value.id
      ) {
        throw new Error("The backend returned an invalid controller.");
      }
      if (stopped) {
        void release(value.id);
        return;
      }
      const id = value.id;
      active = id;
      setRemoteController(id);
      onReady(id);
      timer = setTimeout(() => void heartbeat(id), heartbeatDelay);
    } catch (error) {
      if (!stopped) {
        const message =
          error instanceof TypeError ||
          (error instanceof DOMException && error.name === "TimeoutError")
            ? "Cannot reach the backend. Check its address and network. Browsers may block HTTPS-to-HTTP requests or cross-site proxy cookies."
            : error instanceof Error
              ? error.message
              : "Cannot connect to the remote backend.";
        if (active) disconnect(message);
        else {
          onLost(message);
          retry();
        }
      }
    }
  }

  void acquire();
  return {
    disconnected: (message?: string) => disconnect(message),
    close() {
      stopped = true;
      clearTimeout(timer);
      const id = active;
      active = undefined;
      setRemoteController(undefined);
      if (id) void release(id);
    },
  };
}
