import { afterEach, expect, it, spyOn } from "bun:test";
import { cleanupFixtures, fixture } from "../../pi/test-fixture";
import { waitFor } from "../../test-support/wait";
import { createHandler } from "./conversation-prompt-fixture";

afterEach(cleanupFixtures);

it("reports an asynchronous failure after prompt acceptance", async () => {
  const { root } = await fixture();
  const { handler, errors, operations, post } = createHandler(root);
  let reject!: (error: Error) => void;
  const pending = new Promise<void>((_resolve, fail) => {
    reject = fail;
  });

  const prompt = spyOn(handler.conversation, "prompt").mockImplementation(
    (_sessionId, _text, accepted) => {
      accepted?.();
      return pending;
    },
  );
  try {
    prompt.mockRejectedValueOnce(new Error("Fixture preflight rejection"));
    const rejected = await post("prompt", { sessionId: "session", text: "hello" });
    expect(rejected.status).toBe(409);
    expect(await rejected.text()).toContain("Fixture preflight rejection");
    expect((await post("prompt", { sessionId: "session", text: "hello" })).status).toBe(202);
    reject(new Error("Fixture failure after acceptance"));
    await waitFor(() => errors.length > 0);
    expect(errors.map((error) => error.message)).toEqual(["Fixture failure after acceptance"]);
    expect(operations).toEqual(["conversation"]);
  } finally {
    prompt.mockRestore();
    await handler.close();
  }
});
