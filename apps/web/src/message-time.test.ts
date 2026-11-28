import { afterEach, expect, it, vi } from "vite-plus/test";
import { relativeMessageTime } from "./message-time";

afterEach(() => vi.restoreAllMocks());

it.each([
  [0, "now"],
  [-45_000, "45 seconds ago"],
  [-60_000, "1 minute ago"],
  [-3_599_000, "59 minutes ago"],
  [-3_600_000, "1 hour ago"],
  [-7_140_000, "1 hour, 59 minutes ago"],
  [-86_399_000, "23 hours, 59 minutes ago"],
  [-86_400_000, "1 day ago"],
  [-169_200_000, "1 day, 23 hours ago"],
  [-176_400_000, "2 days, 1 hour ago"],
  [-34_560_000_000, "400 days ago"],
  [7_140_000, "in 1 hour, 59 minutes"],
  [169_200_000, "in 1 day, 23 hours"],
] as const)("formats an elapsed time of %i milliseconds", (offset, expected) => {
  const now = 1_700_000_000_000;
  vi.spyOn(Date, "now").mockReturnValue(now);
  expect(relativeMessageTime(now + offset)).toBe(expected);
});
