type SharedBufferEvent = {
  additionalData: unknown;
  getBuffer(): ArrayBuffer;
};

type WebView = {
  addEventListener(
    type: "sharedbufferreceived",
    listener: (event: SharedBufferEvent) => void,
  ): void;
  removeEventListener(
    type: "sharedbufferreceived",
    listener: (event: SharedBufferEvent) => void,
  ): void;
  releaseBuffer(buffer: ArrayBuffer): void;
};

type Sequence = { document: string; buffer: ArrayBuffer; counter: BigUint64Array };
let sequence: Sequence | undefined;
let initializing: Promise<void> | undefined;
let reportUnavailable = () => {};

export function onForegroundSequenceUnavailable(report: () => void) {
  reportUnavailable = report;
  return () => {
    reportUnavailable = () => {};
  };
}

export function initializeForegroundSequence(): Promise<void> {
  if (sequence) return Promise.resolve();
  if (initializing) return initializing;
  initializing = receiveSequence().finally(() => {
    initializing = undefined;
  });
  return initializing;
}

async function receiveSequence(): Promise<void> {
  const core = window.__TAURI__?.core;
  const webview = (window as Window & { chrome?: { webview?: WebView } }).chrome?.webview;
  if (!core || !webview) throw new Error("The shared feedback sequence is unavailable.");
  const request = crypto.randomUUID();

  let listener!: (event: SharedBufferEvent) => void;
  let timeout!: ReturnType<typeof setTimeout>;
  let candidate: Sequence | undefined;
  let accepted = false;
  const received = new Promise<Sequence>((resolve, reject) => {
    listener = (event) => {
      const data = event.additionalData;
      if (
        typeof data !== "object" ||
        data === null ||
        !("type" in data) ||
        data.type !== "goldfinch-feedback-sequence"
      )
        return;
      try {
        const buffer = event.getBuffer();
        if (!("request" in data) || data.request !== request) {
          webview.releaseBuffer(buffer);
          return;
        }
        if (candidate) {
          webview.releaseBuffer(buffer);
          return;
        }
        if (
          !("document" in data) ||
          typeof data.document !== "string" ||
          !/^\d{1,20}$/u.test(data.document) ||
          BigInt(data.document) > 0xffffffffffffffffn
        ) {
          webview.releaseBuffer(buffer);
          throw new Error("Invalid feedback document.");
        }
        if (!(buffer instanceof ArrayBuffer) || buffer.byteLength !== 8) {
          webview.releaseBuffer(buffer);
          throw new Error("Invalid shared feedback sequence.");
        }
        candidate = { document: data.document, buffer, counter: new BigUint64Array(buffer) };
        resolve(candidate);
      } catch (error) {
        reject(error);
      }
    };
    webview.addEventListener("sharedbufferreceived", listener);
  });
  const timedOut = new Promise<never>((_, reject) => {
    timeout = setTimeout(() => reject(new Error("The feedback sequence request timed out.")), 5000);
  });
  try {
    const [value] = await Promise.race([
      Promise.all([received, core.invoke("plugin:desktop|feedback_share_sequence", { request })]),
      timedOut,
    ]);
    sequence = value;
    accepted = true;
  } finally {
    clearTimeout(timeout);
    webview.removeEventListener("sharedbufferreceived", listener);
    if (!accepted && candidate) webview.releaseBuffer(candidate.buffer);
  }
}

export function reserveForegroundSequence(): { document: string; sequence: string } {
  if (!sequence) throw new Error("The shared feedback sequence is unavailable.");
  const counter = sequence.counter;
  try {
    while (true) {
      const current = Atomics.load(counter, 0);
      if (current === 0xffffffffffffffffn)
        throw new Error("Feedback sequence exhausted. Restart Goldfinch to restore history.");
      const next = current + 1n;
      if (Atomics.compareExchange(counter, 0, current, next) === current)
        return { document: sequence.document, sequence: next.toString() };
    }
  } catch (error) {
    if (counter.buffer.byteLength === 0) {
      sequence = undefined;
      reportUnavailable();
      throw new Error("The feedback sequence was detached. Retry announcement history.");
    }
    throw error;
  }
}

export function foregroundSequenceSnapshot(): { document: string; sequence: string } {
  if (!sequence) throw new Error("The shared feedback sequence is unavailable.");
  if (sequence.counter.buffer.byteLength === 0) {
    sequence = undefined;
    reportUnavailable();
    throw new Error("The feedback sequence was detached. Retry announcement history.");
  }
  return { document: sequence.document, sequence: Atomics.load(sequence.counter, 0).toString() };
}
