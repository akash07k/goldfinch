import { expect, it } from "vite-plus/test";
import { parseHandoffCommand } from "./handoff-command";

it("parses writer and continuation flags before optional instructions", () => {
  expect(parseHandoffCommand("--same --fresh Keep the decision")).toEqual({
    writer: "fresh",
    same: true,
    instructions: "Keep the decision",
  });
  expect(parseHandoffCommand("--live --same")).toEqual({
    writer: "live",
    same: true,
    instructions: "",
  });
  expect(parseHandoffCommand(undefined)).toEqual({
    writer: undefined,
    same: false,
    instructions: "",
  });
  expect(() => parseHandoffCommand("--fresh --live")).toThrow("not both");
  expect(() => parseHandoffCommand("--unknown")).toThrow("Unknown");
});
