import { expect, it } from "vite-plus/test";
import { elapsedMessage, nextProgressMessage, type ProgressBags } from "./progress-messages";
import { plain } from "./progress-themes-mood";

it("plays every progress message of a style before repeating one", () => {
  const bags: ProgressBags = {};
  const draw = (style: "mixed" | "plain", count: number) =>
    Array.from({ length: count }, () => nextProgressMessage(bags, style));
  expect(new Set(draw("mixed", 500)).size).toBe(500);
  const drawn = draw("plain", 50);
  expect(new Set(drawn)).toEqual(new Set(plain.messages));
  expect(drawn).toContain(nextProgressMessage(bags, "plain"));
});

it("keeps elapsed lines in the chosen style", () => {
  expect(elapsedMessage(1, "space")).toContain("1 minute");
  expect(elapsedMessage(4, "space")).toBe(
    elapsedMessage(1, "space").replace("1 minute", "4 minutes"),
  );
});
