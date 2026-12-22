type ByteReader<T extends ArrayBufferLike> = {
  read(): Promise<{ done: boolean; value?: Uint8Array<T> }>;
};
const eventReaders = new WeakMap<object, () => Promise<string>>();

export function eventReader<T extends ArrayBufferLike>(reader: ByteReader<T>) {
  const existing = eventReaders.get(reader);
  if (existing) return existing;
  const decoder = new TextDecoder();
  let buffer = "";
  const next = async () => {
    while (!buffer.includes("\n\n")) {
      const result = await reader.read();
      if (result.done) throw new Error("Expected an event, but the stream ended");
      if (!result.value) throw new Error("Expected event bytes, but the stream returned none.");
      buffer += decoder.decode(result.value, { stream: true });
    }
    const end = buffer.indexOf("\n\n") + 2;
    const event = buffer.slice(0, end);
    buffer = buffer.slice(end);
    return event;
  };
  eventReaders.set(reader, next);
  return next;
}

export async function eventUntil<T extends ArrayBufferLike>(
  reader: ByteReader<T>,
  expected: string,
) {
  const next = eventReader(reader);
  while (true) {
    const event = await next();
    if (event.includes(expected)) return event;
  }
}

export async function readTextUntil<T extends ArrayBufferLike>(
  reader: ByteReader<T>,
  expected: string,
) {
  const decoder = new TextDecoder();
  let text = "";
  while (!text.includes(expected)) {
    const result = await reader.read();
    if (result.done) throw new Error(`Stream ended before ${JSON.stringify(expected)}.`);
    if (!result.value) throw new Error("Expected text bytes, but the stream returned none.");
    text += decoder.decode(result.value, { stream: true });
  }
  return text;
}
