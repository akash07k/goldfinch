import { afterEach, expect, it } from "bun:test";
import { defaultSettings, validateNotificationHistory } from "contracts";
import { cleanupFixtures, fixture } from "../../pi/test-fixture";
import { createFoundationHandler } from "../foundation";

afterEach(cleanupFixtures);

it("shares persisted changes and clearing with connected frontends", async () => {
  const { root } = await fixture(false);
  const errors: Error[] = [];
  const unused = async () => {
    throw new Error("Unexpected settings action");
  };
  const handler = createFoundationHandler(
    () => ({ type: "foundation-state", appVersion: "1", settings: defaultSettings }),
    () => "http://127.0.0.1:1234",
    (error) => errors.push(error),
    unused,
    root,
    unused,
    unused,
    unused,
    unused,
  );
  const request = (body?: unknown) =>
    handler.app.request("http://127.0.0.1:1234/api/notifications", {
      method: body === undefined ? "GET" : "POST",
      ...(body === undefined
        ? {}
        : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    });
  const next = async (reader: Pick<ReadableStreamDefaultReader<Uint8Array>, "read">) => {
    const result = await reader.read();
    if (result.done) throw new Error("Event stream ended");
    return new TextDecoder().decode(result.value);
  };
  try {
    const first = (await handler.app.request("http://127.0.0.1:1234/api/events")).body!.getReader();
    const second = (
      await handler.app.request("http://127.0.0.1:1234/api/events")
    ).body!.getReader();
    await next(first);
    await next(first);
    await next(second);
    await next(second);
    const created = await request({
      type: "append",
      value: { source: "frontend", kind: "warning", message: "Fixture notice" },
    });
    expect(created.status).toBe(201);
    const entry: unknown = await created.json();
    const history = validateNotificationHistory(await (await request()).json());
    expect(entry).toEqual(history.entries[0]);
    expect(await next(first)).toContain("event: notification-change");
    expect(await next(second)).toContain("event: notification-change");
    expect((await request({ type: "remove", value: history.entries[0]!.id })).status).toBe(200);
    expect(await next(first)).toContain("event: notification-change");
    expect(await next(second)).toContain("event: notification-change");
    expect(validateNotificationHistory(await (await request()).json()).entries).toEqual([]);
    await request({
      type: "append",
      value: { source: "frontend", kind: "info", message: "Clear all" },
    });
    await next(first);
    await next(second);
    expect((await request({ type: "clear" })).status).toBe(200);
    expect(await next(first)).toContain("event: notification-change");
    expect(await next(second)).toContain("event: notification-change");
    expect(validateNotificationHistory(await (await request()).json()).entries).toEqual([]);
    expect((await request({ type: "clear", value: "unexpected" })).status).toBe(400);
    expect(
      (await request({ type: "append", value: { source: "backend", kind: "info", message: "X" } }))
        .status,
    ).toBe(400);
    expect(errors).toEqual([]);
    await first.cancel();
    await second.cancel();
  } finally {
    await handler.close();
  }
});
