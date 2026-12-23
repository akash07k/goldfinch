import type { SSEStreamingApi } from "hono/streaming";

export type Event = { name: string; data: string };
export type Subscriber = {
  enqueue: (event: Event) => void;
  finishWith: (event: Event) => void;
  stop: () => void;
  finished: Promise<void>;
  discovery: boolean;
  controller?: string;
};

// Bounded by size, not count: one burst of model output is thousands of small events.
const maxPendingCharacters = 32 * 1024 * 1024;

export async function serveEvents(
  stream: SSEStreamingApi,
  subscribers: Set<Subscriber>,
  discovery: boolean,
  initialize: (subscriber: Subscriber) => void,
  reportError: (error: Error) => void,
  heartbeat: boolean,
  canDeliver: () => boolean,
  controller?: string,
) {
  const queue: (Event & { final?: boolean })[] = [];
  let pendingCharacters = 0;
  let ended = false;
  let wake: (() => void) | undefined;
  let finish: () => void = () => {};
  const finished = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const end = () => {
    if (ended) return;
    ended = true;
    wake?.();
  };
  function enqueue(event: Event & { final?: boolean }) {
    if (ended) return;
    if (!canDeliver()) {
      stream.abort();
      return;
    }
    // A single event larger than the limit is still delivered.
    if (queue.length && pendingCharacters + event.data.length > maxPendingCharacters) {
      reportError(new Error("Foundation event subscriber fell behind"));
      stream.abort();
      return;
    }
    pendingCharacters += event.data.length;
    queue.push(event);
    wake?.();
  }
  const subscriber: Subscriber = {
    discovery,
    controller,
    enqueue,
    finishWith: (event) => enqueue({ ...event, final: true }),
    stop: () => stream.abort(),
    finished,
  };
  stream.onAbort(end);
  subscribers.add(subscriber);
  const timer = heartbeat
    ? setInterval(() => subscriber.enqueue({ name: "heartbeat", data: "{}" }), 10_000)
    : undefined;
  async function writeEvent(name: string, data: string) {
    const bytes = new TextEncoder().encode(`event: ${name}\ndata: ${data}\n\n`);
    // Hono's writeSSE suppresses write errors; pipe propagates them.
    await stream.pipe(
      new ReadableStream({
        start(controller) {
          controller.enqueue(bytes);
          controller.close();
        },
      }),
    );
  }
  try {
    initialize(subscriber);
    while (!ended) {
      const event = queue.shift();
      if (event === undefined) {
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
        wake = undefined;
      } else {
        pendingCharacters -= event.data.length;
        if (!canDeliver()) {
          stream.abort();
          break;
        }
        await writeEvent(event.name, event.data);
        if (event.final) end();
      }
    }
  } catch (error) {
    if (!ended) {
      reportError(error instanceof Error ? error : new Error(String(error)));
      try {
        await writeEvent(
          "error",
          JSON.stringify({ code: "stream-error", message: "The event stream failed" }),
        );
      } catch (writeError) {
        if (!ended)
          reportError(writeError instanceof Error ? writeError : new Error(String(writeError)));
      }
    }
  } finally {
    clearInterval(timer);
    end();
    subscribers.delete(subscriber);
    finish();
  }
}
