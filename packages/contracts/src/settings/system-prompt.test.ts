import { expect, it } from "vite-plus/test";
import {
  validateEffectiveSystemPrompt,
  validateEffectiveSystemPromptRequest,
  validateSystemPromptRequest,
  validateSystemPromptResult,
} from "./system-prompt.js";

it("accepts scoped prompt actions and rejects invalid identities or fields", () => {
  expect(
    validateSystemPromptRequest({ action: "load", scope: "global", file: "replacement" }),
  ).toMatchObject({ scope: "global" });
  expect(() =>
    validateSystemPromptRequest({ action: "load", scope: "project", file: "append" }),
  ).toThrow();
  expect(() =>
    validateSystemPromptRequest({
      action: "save",
      scope: "global",
      file: "replacement",
      revision: "revision",
      content: "",
      path: "untrusted",
    }),
  ).toThrow();
  expect(
    validateSystemPromptResult({
      scope: "project",
      file: "append",
      sessionId: "session",
      path: "file",
      revision: "revision",
      content: "",
      linked: false,
      activeTrusted: false,
    }).content,
  ).toBe("");
});

it("validates the session-bound effective prompt snapshot", () => {
  expect(validateEffectiveSystemPromptRequest({ sessionId: "session" })).toEqual({
    sessionId: "session",
  });
  expect(() => validateEffectiveSystemPromptRequest({ sessionId: "" })).toThrow();
  expect(() =>
    validateEffectiveSystemPromptRequest({ sessionId: "session", path: "other" }),
  ).toThrow();
  expect(validateEffectiveSystemPrompt({ sessionId: "session", text: "", readAt: 0 }).text).toBe(
    "",
  );
  expect(() =>
    validateEffectiveSystemPrompt({ sessionId: "session", text: "prompt", readAt: 9e15 }),
  ).toThrow();
});
