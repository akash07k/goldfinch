import { expect, it } from "bun:test";
import { resourceDiagnostic } from "./resource-diagnostic";

it("preserves resource warnings even without a source path", () => {
  expect(resourceDiagnostic({ type: "warning", message: "Resource warning" })).toEqual({
    type: "warning",
    message: "Resource warning",
  });
});
