import { expect, it, vi } from "vite-plus/test";
import { HttpError } from "../platform/http";
import { createNotificationDelivery } from "./notification-delivery";

const draft = { source: "frontend", kind: "success", message: "Copied." } as const;
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

it("queues known-unsent items, reports overflow, and sends after reconnect", async () => {
  const first = { ...draft, message: "First" };
  const second = { ...draft, message: "Second" };
  const third = { ...draft, message: "Third" };
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  type Notification = Parameters<Parameters<typeof createNotificationDelivery>[2]>[0];
  const send = vi.fn(async (notification: Notification) => {
    if (notification.message === "First") await gate;
  });
  const delivery = createNotificationDelivery(
    () => "one",
    () => true,
    send,
    2,
  );
  delivery.record(first);
  delivery.record(second);
  delivery.record(third);
  expect(delivery.snapshot()).toMatchObject({ queued: 2, overflow: 1 });
  expect(send).not.toHaveBeenCalled();
  delivery.setConnected(true);
  await settle();
  expect(send).toHaveBeenCalledExactlyOnceWith(first);
  release();
  await settle();
  expect(send.mock.calls.map(([notification]) => notification)).toEqual([first, second]);
  expect(delivery.snapshot()).toMatchObject({ queued: 0, sending: false, overflow: 1 });
});

it("does not retry an uncertain save or send a queue to another backend", async () => {
  let backend = "one";
  const send = vi.fn(async () => {
    throw new TypeError("Connection lost");
  });
  const delivery = createNotificationDelivery(
    () => backend,
    () => true,
    send,
  );
  delivery.setConnected(true);
  delivery.record(draft);
  await settle();
  delivery.setConnected(false);
  delivery.record(draft);
  backend = "two";
  delivery.setConnected(true);
  await settle();
  expect(send).toHaveBeenCalledTimes(1);
  expect(delivery.snapshot()).toMatchObject({ uncertain: 1, queued: 1 });
  expect(delivery.snapshot().message).toContain("different backend");
  backend = "one";
  delivery.setConnected(true);
  await settle();
  expect(send).toHaveBeenCalledTimes(2);
  expect(delivery.snapshot().uncertain).toBe(2);
});

it("clears a resolved backend mismatch without clearing an earlier uncertain result", async () => {
  let backend = "one";
  const send = vi.fn(async () => {}).mockRejectedValueOnce(new TypeError("Connection lost"));
  const delivery = createNotificationDelivery(
    () => backend,
    () => true,
    send,
  );
  delivery.setConnected(true);
  delivery.record(draft);
  await settle();
  delivery.setConnected(false);
  delivery.record(draft);
  backend = "two";
  delivery.setConnected(true);
  expect(delivery.snapshot().message).toContain("different backend");
  backend = "one";
  delivery.setConnected(true);
  await settle();
  expect(send).toHaveBeenCalledTimes(2);
  expect(delivery.snapshot()).toMatchObject({ queued: 0, uncertain: 1, message: "" });
});

it("preserves a later queue warning when a backend mismatch resolves", async () => {
  let backend = "one";
  const delivery = createNotificationDelivery(
    () => backend,
    () => true,
    vi.fn(async () => {}),
    1,
  );
  delivery.record(draft);
  backend = "two";
  delivery.setConnected(true);
  delivery.record(draft);
  expect(delivery.snapshot().message).toContain("queue is full");
  backend = "one";
  delivery.setConnected(true);
  await settle();
  expect(delivery.snapshot().message).toContain("queue is full");
});

it("reports an acknowledged rejection without calling it saved", async () => {
  const send = vi.fn(async () => {
    throw new HttpError("Invalid request.", 400, "invalid-request");
  });
  const delivery = createNotificationDelivery(
    () => "one",
    () => true,
    send,
  );
  delivery.setConnected(true);
  delivery.record(draft);
  await settle();
  expect(delivery.snapshot()).toMatchObject({ failed: 1, uncertain: 0, queued: 0 });
  expect(delivery.snapshot().message).toContain("not saved");
});

it("treats a server error as uncertain because the write may already have occurred", async () => {
  const send = vi.fn(async () => {
    throw new HttpError("Cannot save notification.", 500, "notification-save-failed");
  });
  const delivery = createNotificationDelivery(
    () => "one",
    () => true,
    send,
  );
  delivery.setConnected(true);
  delivery.record(draft);
  await settle();
  expect(delivery.snapshot()).toMatchObject({ failed: 0, uncertain: 1, queued: 0 });
  expect(send).toHaveBeenCalledOnce();
});

it("retains a known-unsent item until the transport becomes available", async () => {
  let ready = false;
  const send = vi.fn(async () => {});
  const delivery = createNotificationDelivery(
    () => "one",
    () => ready,
    send,
  );
  delivery.setConnected(true);
  delivery.record(draft);
  expect(delivery.snapshot().queued).toBe(1);
  ready = true;
  delivery.setConnected(true);
  await settle();
  expect(send).toHaveBeenCalledTimes(1);
  expect(delivery.snapshot().queued).toBe(0);
});
