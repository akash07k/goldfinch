import { afterAll, afterEach } from "vite-plus/test";

// Happy DOM reports AltGraph for every Alt key, unlike browsers.
if (typeof navigator !== "undefined" && navigator.userAgent.includes("HappyDOM")) {
  const modifierState: unknown = Reflect.get(KeyboardEvent.prototype, "getModifierState");
  if (typeof modifierState !== "function") throw new Error("Keyboard modifier state unavailable.");
  KeyboardEvent.prototype.getModifierState = function (key) {
    return key === "AltGraph" ? false : Reflect.apply(modifierState, this, [key]) === true;
  };
}

const blockedRequests: string[] = [];

function block(transport: string): never {
  const message = `Unexpected ${transport} request in test; provide a fixture or mock.`;
  blockedRequests.push(message);
  throw new Error(message);
}

Object.defineProperties(globalThis, {
  fetch: {
    configurable: true,
    writable: true,
    value: (input: unknown, init?: RequestInit) => {
      if ((!init?.method || init.method === "GET") && typeof input === "string") {
        if (input === "/api/notifications") return Promise.resolve(Response.json({ entries: [] }));
        if (input === "/api/notifications/pending") return Promise.resolve(Response.json([]));
        if (input === "/api/notifications/status")
          return Promise.resolve(Response.json({ writeFailures: 0 }));
        if (input === "/api/conversation/question-recovery")
          return Promise.resolve(Response.json({ records: [], unreadable: 0 }));
        if (input === "/api/backend-updates")
          return Promise.resolve(Response.json({ target: "standalone", includePrerelease: false }));
      }
      if (init?.method === "POST" && input === "/api/backend-updates/check")
        return Promise.resolve(Response.json({ status: "none" }));
      return block("fetch");
    },
  },
  EventSource: {
    configurable: true,
    writable: true,
    value: class {
      constructor() {
        block("EventSource");
      }
    },
  },
  XMLHttpRequest: {
    configurable: true,
    writable: true,
    value: class {
      constructor() {
        block("XMLHttpRequest");
      }
    },
  },
  WebSocket: {
    configurable: true,
    writable: true,
    value: class {
      constructor() {
        block("WebSocket");
      }
    },
  },
});

export function reportBlockedRequests() {
  const requests = blockedRequests.splice(0);
  if (requests.length) throw new Error(requests.join("\n"));
}

afterEach(reportBlockedRequests);
afterAll(reportBlockedRequests);
