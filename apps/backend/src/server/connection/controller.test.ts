import { expect, it } from "bun:test";
import { createController } from "./controller";

it("keeps controllers independent while a released request settles", () => {
  const controller = createController();
  const first = controller.acquire(0);
  expect(first).toBeDefined();
  expect(controller.owns(first!, 1)).toBe(true);
  const finish = controller.begin(first!, 1);
  expect(finish).toBeDefined();
  const second = controller.acquire(1);
  expect(second).toBeDefined();
  expect(second).not.toBe(first);
  expect(controller.owns(second!, 2)).toBe(true);
  expect(controller.release(first!, 2)).toBe(true);
  expect(controller.owns(first!, 2)).toBe(false);
  expect(controller.begin(first!, 2)).toBeUndefined();
  const finishSecond = controller.begin(second!, 2);
  expect(finishSecond).toBeDefined();
  finish!();
  finishSecond!();
  expect(controller.owns(second!, 3)).toBe(true);
  expect(controller.begin(first!, 3)).toBeUndefined();
});

it("expires abandoned controllers and rejects their stale actions", () => {
  const controller = createController();
  const first = controller.acquire(0)!;
  const second = controller.acquire(0)!;
  expect(controller.heartbeat(first, 20_000)).toBe(true);
  expect(controller.heartbeat(second, 29_000)).toBe(true);
  expect(controller.heartbeat(second, 40_000)).toBe(true);
  const finish = controller.begin(first, 49_999)!;
  expect(controller.heartbeat(first, 50_000)).toBe(false);
  expect(controller.owns(first, 50_000)).toBe(false);
  expect(controller.begin(first, 50_000)).toBeUndefined();
  expect(controller.owns(second, 50_000)).toBe(true);
  finish();
  expect(controller.owns(second, 50_001)).toBe(true);
  expect(controller.heartbeat(first, 50_001)).toBe(false);
});

it("reports each released or expired controller once even with pending requests", () => {
  const closed: string[] = [];
  const controller = createController((id) => closed.push(id));
  const first = controller.acquire(0)!;
  const finish = controller.begin(first, 1)!;
  expect(controller.release(first, 2)).toBe(true);
  expect(controller.release(first, 3)).toBe(false);
  expect(closed).toEqual([first]);
  finish();
  const second = controller.acquire(4)!;
  expect(controller.owns(second, 30_004)).toBe(false);
  expect(controller.owns(second, 30_005)).toBe(false);
  expect(closed).toEqual([first, second]);
});

it("counts active frontends and revokes them while admitted requests settle", () => {
  const closed: string[] = [];
  const controller = createController((id) => closed.push(id));
  const first = controller.acquire(0);
  const second = controller.acquire(1);
  const finish = controller.begin(first, 1)!;
  expect(controller.count(1)).toBe(2);
  controller.revokeAll();
  expect(closed).toEqual([first, second]);
  expect(controller.count(2)).toBe(0);
  expect(controller.begin(first, 2)).toBeUndefined();
  expect(controller.heartbeat(second, 2)).toBe(false);
  finish();
  expect(closed).toEqual([first, second]);
  controller.acquire(3);
  expect(controller.count(30_003)).toBe(0);
  expect(closed).toHaveLength(3);
});
