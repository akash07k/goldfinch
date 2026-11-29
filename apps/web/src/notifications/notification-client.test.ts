import { afterEach, expect, it, vi } from "vite-plus/test";
import {
  clearAllNotifications,
  notificationDelivery,
  recordFrontendNotification,
} from "./notification-client";

afterEach(() => {
  notificationDelivery.setConnected(false);
  vi.unstubAllGlobals();
});

it("sends a queued frontend notification and requires a matching acknowledgment", async () => {
  const fetch = vi.fn(async (_url: string, init?: RequestInit) => {
    if (typeof init?.body !== "string") throw new Error("Missing notification body");
    const body = JSON.parse(init.body) as {
      value: { source: string; kind: string; message: string };
    };
    return Response.json({
      ...body.value,
      id: "saved",
      createdAt: "2026-01-01T00:00:00.000Z",
    });
  });
  vi.stubGlobal("fetch", fetch);
  recordFrontendNotification("success", "Message copied.");
  expect(notificationDelivery.snapshot().queued).toBe(1);
  expect(fetch).not.toHaveBeenCalled();
  notificationDelivery.setConnected(true);
  await vi.waitFor(() => expect(notificationDelivery.snapshot().sending).toBe(false));
  expect(fetch).toHaveBeenCalledOnce();
  expect(notificationDelivery.snapshot()).toMatchObject({ queued: 0, uncertain: 0, failed: 0 });
});

it("reports an invalid acknowledgment as uncertain without retrying", async () => {
  const fetch = vi.fn(async () =>
    Response.json({
      id: "saved",
      createdAt: "2026-01-01T00:00:00.000Z",
      source: "frontend",
      kind: "success",
      message: "Another notification",
    }),
  );
  vi.stubGlobal("fetch", fetch);
  notificationDelivery.setConnected(true);
  recordFrontendNotification("success", "Message copied.");
  await vi.waitFor(() => expect(notificationDelivery.snapshot().sending).toBe(false));
  expect(notificationDelivery.snapshot()).toMatchObject({ queued: 0, uncertain: 1 });
  notificationDelivery.setConnected(false);
  notificationDelivery.setConnected(true);
  expect(fetch).toHaveBeenCalledOnce();
});

it("clears shared history only when the backend acknowledges the request", async () => {
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ ok: true }));
  vi.stubGlobal("fetch", fetch);
  await clearAllNotifications();
  expect(fetch).toHaveBeenCalledWith(
    "/api/notifications",
    expect.objectContaining({ method: "POST", body: JSON.stringify({ type: "clear" }) }),
  );
  fetch.mockResolvedValueOnce(Response.json({ ok: false }));
  await expect(clearAllNotifications()).rejects.toThrow("Invalid notification removal response");
});
