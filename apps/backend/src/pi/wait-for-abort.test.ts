import { it } from "bun:test";
import { rejects } from "node:assert/strict";
import { waitForAbort } from "./wait-for-abort";

it("honors an already-aborted signal even when the operation has resolved", async () => {
  const abort = new AbortController();
  abort.abort(new Error("Canceled"));
  await rejects(waitForAbort(Promise.resolve("finished"), abort.signal), /canceled/i);
});
