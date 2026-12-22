// A generous limit for work that should happen. Slow hosted runners need the margin, and a
// passing test never waits for it. Do not use it to assert that something does not happen.
export const waitLimitMs = 20_000;

type Missing = false | null | undefined;

export async function waitFor<T>(
  read: () => T | Missing | Promise<T | Missing>,
  label = String(read),
  limitMs = waitLimitMs,
): Promise<T> {
  const deadline = performance.now() + limitMs;
  while (true) {
    const value = await read();
    if (value !== false && value !== null && value !== undefined) return value;
    if (performance.now() >= deadline) {
      throw new Error(`Timed out after ${limitMs} ms waiting for ${label}.`);
    }
    await Bun.sleep(5);
  }
}

export async function within<T>(
  pending: Promise<T>,
  label: string,
  limitMs = waitLimitMs,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error(`Timed out after ${limitMs} ms waiting for ${label}.`)),
      limitMs,
    );
  });
  try {
    return await Promise.race([pending, expired]);
  } finally {
    clearTimeout(timer);
  }
}
