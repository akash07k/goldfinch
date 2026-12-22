import { expect, it } from "bun:test";
import { join } from "node:path";

import { runBatches, suites } from "./test-batches";

it("lists every tool test exactly once", () => {
  const found = [...new Bun.Glob("**/*.test.ts").scanSync({ cwd: import.meta.dir })]
    // The Velopack test needs the vpk CLI, so CI runs it as its own step.
    .filter((file) => !file.endsWith("feed.integration.test.ts"))
    .map((file) => join("tools", file));
  const listed = suites.tools.batches.flat().filter((item) => item.endsWith(".test.ts"));
  expect(listed.toSorted()).toEqual(found.toSorted());
});

it("runs later batches after a failure and reports every failed batch", async () => {
  const ran: string[] = [];
  const failed = await runBatches([["first"], ["second"], ["third"]], async ([name]) => {
    ran.push(name!);
    return name === "second" ? 0 : 1;
  });
  expect(ran).toEqual(["first", "second", "third"]);
  expect(failed).toEqual([1, 3]);
});
