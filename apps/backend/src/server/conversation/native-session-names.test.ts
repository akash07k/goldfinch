import { expect, it } from "bun:test";
import { createNativeSessionNames } from "./native-session-names";

it("publishes only changed names and removes sessions that disappear", () => {
  const updates: { id: string; name?: string }[] = [];
  const receive = createNativeSessionNames((id, name) =>
    updates.push({ id, ...(name && { name }) }),
  );
  receive({
    session: { sessionId: "one", name: "Original" },
    background: [{ sessionId: "two" }],
  });
  receive({
    session: { sessionId: "two" },
    background: [{ sessionId: "one", name: "Original" }],
  });
  receive({
    session: { sessionId: "two", name: "  Renamed: Two  " },
  });
  expect(updates).toEqual([
    { id: "one", name: "Original" },
    { id: "two", name: "Untitled session" },
    { id: "two", name: "Renamed: Two" },
    { id: "one" },
  ]);
});
