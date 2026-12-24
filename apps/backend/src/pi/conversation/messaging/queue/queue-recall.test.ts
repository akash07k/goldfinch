import { expect, it } from "bun:test";
import { createQueueRecalls } from "./queue-recall";

it("keeps each cleared batch until acknowledged for its originating session", () => {
  let steering = ["first", "first"];
  let followUp = ["later"];
  const queue = {
    getSteeringMessages: () => steering,
    getFollowUpMessages: () => followUp,
    clearQueue() {
      const cleared = { steering, followUp };
      steering = [];
      followUp = [];
      return cleared;
    },
  };
  const recalls = createQueueRecalls(
    () => queue,
    () => {},
  );
  recalls.capture("first-session");
  steering = ["next"];
  recalls.capture("first-session");
  recalls.capture("second-session");
  const receipts = recalls.snapshot("first-session");
  expect(receipts.map(({ steering, followUp }) => ({ steering, followUp }))).toEqual([
    { steering: ["first", "first"], followUp: ["later"] },
    { steering: ["next"], followUp: [] },
  ]);
  expect(recalls.snapshot("second-session")).toEqual([]);
  recalls.acknowledge("second-session", receipts[0]!.id);
  expect(recalls.snapshot("first-session")).toHaveLength(2);
  receipts[0]!.steering.push("changed");
  expect(recalls.snapshot("first-session")[0]?.steering).toEqual(["first", "first"]);
  expect(recalls.claim("first-session", receipts[0]!.id, null, false, () => true)).toBe("claimed");
  recalls.acknowledge("first-session", receipts[0]!.id);
  recalls.acknowledge("first-session", receipts[0]!.id);
  expect(recalls.snapshot("first-session")).toHaveLength(1);
});

it("retains an explicitly uncertain batch if clearing throws", () => {
  let recalls!: ReturnType<typeof createQueueRecalls>;
  const observed: ReturnType<typeof recalls.snapshot>[] = [];
  recalls = createQueueRecalls(
    () => ({
      getSteeringMessages: () => ["keep"],
      getFollowUpMessages: () => [],
      clearQueue: () => {
        observed.push(recalls.snapshot("session"));
        throw new Error("clear failed");
      },
    }),
    () => observed.push(recalls.snapshot("session")),
  );
  expect(() => recalls.capture("session")).toThrow("clear failed");
  expect(observed[0]).toEqual([]);
  expect(observed[1]).toEqual([
    expect.objectContaining({ steering: ["keep"], followUp: [], uncertain: true }),
  ]);
});

it("still recalls newer messages while an earlier delivery is uncertain", () => {
  let followUp = ["newer"];
  const recalls = createQueueRecalls(
    () => ({
      getSteeringMessages: () => [],
      getFollowUpMessages: () => followUp,
      clearQueue: () => {
        const cleared = { steering: [], followUp };
        followUp = [];
        return cleared;
      },
    }),
    () => {},
  );
  recalls.preserveUncertain("session", "older", "followUp");
  expect(recalls.capture("session")).toBe(1);
  expect(recalls.snapshot("session")).toEqual([
    expect.objectContaining({ followUp: ["older"], uncertain: true }),
    expect.objectContaining({ followUp: ["newer"], uncertain: false }),
  ]);
});

it("groups messages arriving during Stop by mode without exposing a partial batch", () => {
  let steering = ["first"];
  let followUp = ["later"];
  const recalls = createQueueRecalls(
    () => ({
      getSteeringMessages: () => steering,
      getFollowUpMessages: () => followUp,
      clearQueue: () => {
        const cleared = { steering, followUp };
        steering = [];
        followUp = [];
        return cleared;
      },
    }),
    () => {},
  );
  const batch = recalls.begin("session");
  batch.capture();
  expect(recalls.snapshot("session")).toEqual([]);
  expect(() => recalls.capture("session")).toThrow(/already in progress/i);
  steering = ["second"];
  followUp = ["last"];
  batch.capture();
  const receiptId = batch.finish();
  expect(recalls.snapshot("session")).toEqual([
    expect.objectContaining({ steering: ["first", "second"], followUp: ["later", "last"] }),
  ]);
  const prior = recalls.snapshot("session")[0]!;
  expect(receiptId).toBe(prior.id);
  const emptyBatch = recalls.begin("session");
  expect(recalls.claim("session", prior.id, null, false, () => true)).toBe("claimed");
  recalls.acknowledge("session", prior.id);
  emptyBatch.capture();
  expect(emptyBatch.finish()).toBeUndefined();
  expect(recalls.snapshot("session")).toEqual([]);
});

it("reserves each recall for its initiator and requires review after disconnection", () => {
  const active = new Set(["first", "second"]);
  const queue = {
    getSteeringMessages: () => ["queued"],
    getFollowUpMessages: () => [],
    clearQueue: () => ({ steering: ["queued"], followUp: [] }),
  };
  const recalls = createQueueRecalls(
    () => queue,
    () => {},
  );
  const batch = recalls.begin("session", "first");
  batch.capture();
  const id = batch.finish()!;
  const isActive = (owner: string | null) => owner === null || active.has(owner);
  expect(recalls.claim("session", id, "second", false, isActive)).toBe("other");
  expect(() => recalls.acknowledge("session", id, "second")).toThrow(/claim/i);
  expect(recalls.claim("session", id, "first", false, isActive)).toBe("claimed");
  active.delete("first");
  expect(recalls.claim("session", id, "second", false, isActive)).toBe("review");
  expect(recalls.snapshot("session")[0]?.steering).toEqual(["queued"]);
  expect(recalls.claim("session", id, "second", true, isActive)).toBe("claimed");
  expect(() => recalls.acknowledge("session", id, "first")).toThrow(/claim/i);
  recalls.acknowledge("session", id, "second");
  expect(recalls.snapshot("session")).toEqual([]);
});

it("requires explicit review before claiming an uncertain send without an origin", () => {
  const recalls = createQueueRecalls(
    () => {
      throw new Error("Unexpected queue access");
    },
    () => {},
  );
  recalls.preserveUncertain("session", "uncertain text", "steer");
  const id = recalls.snapshot("session")[0]!.id;
  expect(recalls.claim("session", id, "first", false, () => true)).toBe("review");
  expect(recalls.claim("session", id, "first", true, () => true)).toBe("claimed");
  expect(recalls.claim("session", id, "second", true, () => true)).toBe("other");
  recalls.acknowledge("session", id, "first");
  expect(recalls.snapshot("session")).toEqual([]);
});
