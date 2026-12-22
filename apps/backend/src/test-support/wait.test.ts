import { expect, it } from "bun:test";
import { waitFor, within } from "./wait";

it("names what it was waiting for when the limit passes", async () => {
  await expect(waitFor(() => false, "a reply", 10)).rejects.toThrow("waiting for a reply");
  await expect(within(new Promise(() => {}), "the exit", 10)).rejects.toThrow(
    "waiting for the exit",
  );
});
