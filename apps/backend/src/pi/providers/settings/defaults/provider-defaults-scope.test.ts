import { afterEach, expect, it, spyOn } from "bun:test";
import { rejects } from "node:assert/strict";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { cleanupFixtures, fixture } from "../../../test-fixture";
import { assessDefaultsScope, includeDefaultInScope } from "./provider-defaults-scope";

afterEach(cleanupFixtures);

it("uses Pi's resolver for patterns and thinking suffixes when adding a model", async () => {
  await fixture();
  const runtime = await ModelRuntime.create({ allowModelNetwork: false });
  const scope = {
    value: ["anthropic/claude-sonnet-4-6:high"],
    source: "global" as const,
    invalid: false,
  };
  const sonnet = { provider: "anthropic", model: "claude-sonnet-4-6" };
  const opus = { provider: "anthropic", model: "claude-opus-4-6" };
  expect(await assessDefaultsScope(scope, sonnet, runtime)).toBe("included");
  expect(await assessDefaultsScope(scope, opus, runtime)).toBe("excluded");
  const updated = await includeDefaultInScope(scope, opus, runtime);
  expect(updated).toEqual(["anthropic/claude-sonnet-4-6:high", "anthropic/claude-opus-4-6"]);
  expect(await assessDefaultsScope({ ...scope, value: updated }, opus, runtime)).toBe("included");
  expect(await assessDefaultsScope(scope, { ...opus, model: "not-a-model" }, runtime)).toBe(
    "unavailable",
  );
});

it("refuses a scope update if availability changes during resolution", async () => {
  await fixture();
  const runtime = await ModelRuntime.create({ allowModelNetwork: false });
  const models = await runtime.getAvailable();
  const sonnet = models.find(
    (model) => model.provider === "anthropic" && model.id === "claude-sonnet-4-6",
  );
  const opus = models.find(
    (model) => model.provider === "anthropic" && model.id === "claude-opus-4-6",
  );
  if (!sonnet || !opus) throw new Error("Missing fixture models");
  const available = spyOn(runtime, "getAvailable");
  available.mockResolvedValueOnce([sonnet, opus]).mockResolvedValueOnce([opus]);
  await rejects(
    includeDefaultInScope(
      { value: ["anthropic/claude-sonnet-4-6"], source: "global", invalid: false },
      { provider: "anthropic", model: "claude-opus-4-6" },
      runtime,
    ),
    /cannot add this model/,
  );
  available.mockRestore();
});
