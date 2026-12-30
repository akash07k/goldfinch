import { expect, it } from "bun:test";
import { rejects } from "node:assert/strict";
import { feedback, feedbackFixture, frame, start } from "./owned-test-fixture";

it("synchronizes current names before activation and forwards subsequent changes", async () => {
  const test = feedbackFixture();
  await test.held;
  test.input.write(frame(start));
  await test.ready;
  test.publishName("one", "Original");
  test.publishName("one", "Renamed");
  test.publishName("removed", "Hidden");
  test.publishName("removed");
  await test.enable();
  test.publishName("one", "Final: name");
  test.publish(feedback);
  test.publishName("one");
  test.input.end();
  await test.running;
  expect(
    test.sent.filter(
      (message) =>
        message.type === "conversation-session-name" ||
        message.type === "conversation-feedback-enabled" ||
        message.type === "conversation-feedback",
    ),
  ).toEqual([
    { type: "conversation-session-name", sessionId: "one", name: "Renamed" },
    { type: "conversation-feedback-enabled", soundMuted: false, progressSpeechMuted: false },
    { type: "conversation-session-name", sessionId: "one", name: "Final: name" },
    { type: "conversation-feedback", feedback },
    { type: "conversation-session-name", sessionId: "one" },
  ]);
});

it("stops the owned backend if a session name update cannot be sent", async () => {
  const test = feedbackFixture((message) => {
    if (message.type === "conversation-session-name") throw new Error("private diagnostic");
  });
  await test.held;
  test.input.write(frame(start));
  await test.ready;
  await test.enable();
  test.publishName("one", "Name");
  test.publish(feedback);
  await rejects(test.running, /Cannot synchronize local session names/);
  expect(test.sent.some((message) => message.type === "conversation-feedback")).toBe(false);
  expect(test.ownerClosed()).toBe(true);
});

it("orders activation and feedback when a name changes during initial synchronization", async () => {
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const test = feedbackFixture(async (message) => {
    if (message.type === "conversation-session-name" && message.name === "Original") {
      started.resolve();
      await release.promise;
    }
  });
  await test.held;
  test.input.write(frame(start));
  await test.ready;
  test.publishName("one", "Original");
  const enabled = test.enable();
  await started.promise;
  test.publishName("one", "Renamed");
  test.publish(feedback);
  release.resolve();
  await enabled;
  test.input.end();
  await test.running;
  expect(
    test.sent.filter(
      (message) =>
        message.type === "conversation-session-name" ||
        message.type === "conversation-feedback-enabled" ||
        message.type === "conversation-feedback",
    ),
  ).toEqual([
    { type: "conversation-session-name", sessionId: "one", name: "Original" },
    { type: "conversation-feedback-enabled", soundMuted: false, progressSpeechMuted: false },
    { type: "conversation-session-name", sessionId: "one", name: "Renamed" },
    { type: "conversation-feedback", feedback },
  ]);
});

it("does not acknowledge feedback activation after initial synchronization fails", async () => {
  const test = feedbackFixture((message) => {
    if (message.type === "conversation-session-name") throw new Error("private diagnostic");
  });
  await test.held;
  test.input.write(frame(start));
  await test.ready;
  test.publishName("one", "Name");
  test.input.write(frame({ type: "enable-conversation-feedback" }));
  await rejects(test.running, /Cannot synchronize local session names/);
  expect(test.sent.some((message) => message.type === "conversation-feedback-enabled")).toBe(false);
  expect(test.ownerClosed()).toBe(true);
});
