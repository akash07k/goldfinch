import { expect, it } from "bun:test";
import { eventReader, eventUntil, readTextUntil } from "./streams";

function reader(...chunks: string[]) {
  const encoder = new TextEncoder();
  let index = 0;
  return {
    async read() {
      const chunk = chunks[index++];
      return chunk === undefined
        ? ({ done: true, value: undefined } as const)
        : ({ done: false, value: encoder.encode(chunk) } as const);
    },
  };
}

it("returns complete events across and within stream chunks", async () => {
  const stream = reader("event: first\ndata: one", "\n\nevent: second\ndata: two\n\n");
  const next = eventReader(stream);
  expect(await next()).toBe("event: first\ndata: one\n\n");
  expect(await next()).toBe("event: second\ndata: two\n\n");
  await expect(eventReader(stream)()).rejects.toThrow("stream ended");
});

it("reads plain text until the expected marker", async () => {
  const stream = reader("listening ", "at http://127.0.0.1:1234\n");
  expect(await readTextUntil(stream, "listening at")).toContain("listening at");
});

it("skips complete events until the expected content", async () => {
  const stream = reader("event: first\ndata: one\n\nevent: state\ndata: expected\n\n");
  expect(await eventUntil(stream, "expected")).toContain("event: state");
});
