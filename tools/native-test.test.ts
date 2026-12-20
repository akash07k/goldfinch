import { expect, it } from "bun:test";
import { rejects } from "node:assert/strict";
import { runNativeTests } from "./native-test";

function fixture(failure?: "prepare" | "warn" | "test" | "done") {
  const events: string[] = [];
  const step = (name: Exclude<typeof failure, undefined>) => async () => {
    events.push(name);
    if (failure === name) throw new Error(`${name} failed`);
  };
  return {
    events,
    steps: {
      prepare: step("prepare"),
      warn: step("warn"),
      async wait(milliseconds: number) {
        events.push(`wait:${milliseconds}`);
      },
      test: step("test"),
      done: step("done"),
    },
  };
}

it("prepares before the warning and waits five seconds before running the native suite", async () => {
  const { events, steps } = fixture();
  await runNativeTests(steps);
  expect(events).toEqual(["prepare", "warn", "wait:5000", "test", "done"]);
});

it("signals completion when the native suite fails", async () => {
  const { events, steps } = fixture("test");
  await expect(runNativeTests(steps)).rejects.toThrow("test failed");
  expect(events).toEqual(["prepare", "warn", "wait:5000", "test", "done"]);
});

it.each(["prepare", "warn"] as const)(
  "does not start native tests when %s fails",
  async (failure) => {
    const { events, steps } = fixture(failure);
    await expect(runNativeTests(steps)).rejects.toThrow(`${failure} failed`);
    expect(events).not.toContain("test");
    expect(events).not.toContain("done");
  },
);

it("reports a completion signal failure", async () => {
  const { events, steps } = fixture("done");
  await expect(runNativeTests(steps)).rejects.toThrow("done failed");
  expect(events).toEqual(["prepare", "warn", "wait:5000", "test", "done"]);
});

it("preserves both failures when the suite and completion signal fail", async () => {
  const { steps } = fixture();
  const testError = new Error("test failed");
  const soundError = new Error("done failed");
  steps.test = async () => {
    throw testError;
  };
  steps.done = async () => {
    throw soundError;
  };
  await rejects(runNativeTests(steps), (error: unknown) => {
    if (!(error instanceof AggregateError)) return false;
    expect(error.message).toBe("Native tests and completion signal failed");
    expect(error.errors).toHaveLength(2);
    expect(error.errors[0]).toBe(testError);
    expect(error.errors[1]).toBe(soundError);
    return true;
  });
});
