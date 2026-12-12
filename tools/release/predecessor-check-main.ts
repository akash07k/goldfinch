import { inspectReleaseFeed } from "../portable/feed";

const [directory, version, expected, ...extra] = Bun.argv.slice(2);
if (!directory || !version || extra.length) {
  throw new Error(
    "Usage: bun tools\\release\\predecessor-check-main.ts <directory> <version> [predecessor]",
  );
}
const actual = await inspectReleaseFeed(directory, version, "before");
if (actual !== expected) {
  throw new Error("The downloaded predecessor does not match the selected release.");
}
