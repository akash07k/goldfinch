import { expect, it } from "vite-plus/test";
import {
  validateHandoffDestination,
  validateHandoffRequest,
  validateHandoffResult,
} from "./session-handoff.js";

it("validates the separate writer and continuation choices", () => {
  const request = {
    sessionId: "source",
    writer: { kind: "fresh", provider: "writer-provider", id: "writer-model" },
    instructions: "Continue",
  };
  expect(validateHandoffRequest(request)).toEqual(request);
  expect(
    validateHandoffRequest({ sessionId: "source", writer: { kind: "live" }, instructions: "" }),
  ).toEqual({ sessionId: "source", writer: { kind: "live" }, instructions: "" });
  expect(() =>
    validateHandoffRequest({ ...request, writer: { kind: "fresh", id: "writer-model" } }),
  ).toThrow();
  const selection = { provider: "next-provider", id: "next-model", thinkingLevel: "high" };
  const destination = { sessionId: "source", continuation: selection };
  expect(validateHandoffDestination(destination)).toEqual(destination);
  expect(() => validateHandoffDestination({ ...destination, prompt: "Draft" })).toThrow();
  expect(() =>
    validateHandoffDestination({
      ...destination,
      continuation: { ...selection, thinkingLevel: "?" },
    }),
  ).toThrow();
  const result = {
    sessionId: "source",
    prompt: "Draft",
    truncated: true,
    sourceSelection: selection,
  };
  expect(validateHandoffResult(result)).toEqual(result);
  expect(() => validateHandoffResult({ ...result, prompt: "" })).toThrow();
});
