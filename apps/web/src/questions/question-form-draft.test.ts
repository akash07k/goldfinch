import { expect, it } from "vite-plus/test";
import { validateQuestionForm, validateQuestionFormResponse } from "contracts";
import { createQuestionFormDraft, prepareQuestionFormResponse } from "./question-form-draft";

it("preserves defaults, explicit empty values, and untouched fields", () => {
  const form = validateQuestionForm({
    message: "Choose",
    requestedSchema: {
      fieldOrder: ["enabled", "count", "text", "tags", "choice"],
      properties: {
        enabled: { type: "boolean", default: false },
        count: { type: "integer", default: 0 },
        text: { type: "string", default: "" },
        tags: { type: "array", items: { type: "string", enum: ["a"] }, default: [] },
        choice: {
          type: "string",
          oneOf: [{ const: "a", title: "First" }],
          optionMetadata: [{ value: "a", recommended: true }],
        },
      },
    },
  });
  const result = prepareQuestionFormResponse(form, createQuestionFormDraft(form));
  expect(result).toEqual({
    status: "ready",
    response: {
      outcome: "answered",
      answers: {
        enabled: { kind: "value", value: false },
        count: { kind: "value", value: 0 },
        text: { kind: "value", value: "" },
        tags: { kind: "multi", values: [] },
        choice: { kind: "skipped" },
      },
    },
    skipped: ["choice"],
  });
  if (result.status !== "ready") throw new Error("Expected a valid response.");
  expect(validateQuestionFormResponse(form, result.response)).toEqual(result.response);
});

it("preserves custom text and comments without coercion", () => {
  const form = validateQuestionForm({
    message: "Choose",
    requestedSchema: {
      fieldOrder: ["count", "choice", "tags"],
      properties: {
        count: { type: "number", allowComment: true },
        choice: { type: "string", enum: ["a"] },
        tags: { type: "array", items: { type: "string", enum: ["a"] } },
      },
    },
  });
  const draft = createQuestionFormDraft(form);
  draft.count = { answer: { kind: "custom", text: "0" }, comment: "" };
  draft.choice = { answer: { kind: "custom", text: "" } };
  draft.tags = { answer: { kind: "multi", values: ["a"], custom: "other" } };
  const result = prepareQuestionFormResponse(form, draft);
  expect(result).toEqual({
    status: "ready",
    response: {
      outcome: "answered",
      answers: {
        count: { kind: "custom", text: "0", comment: "" },
        choice: { kind: "custom", text: "" },
        tags: { kind: "multi", values: ["a"], custom: "other" },
      },
    },
    skipped: [],
  });
  if (result.status !== "ready") throw new Error("Expected a valid response.");
  expect(validateQuestionFormResponse(form, result.response)).toEqual(result.response);
});

it("reports required, strict, and skipped-comment errors by field", () => {
  const form = validateQuestionForm({
    message: "Choose",
    requestedSchema: {
      fieldOrder: ["required", "strict", "commented"],
      properties: {
        required: { type: "string", validation: { required: true } },
        strict: { type: "boolean", validation: { strict: true } },
        commented: { type: "string", allowComment: true },
      },
    },
  });

  const draft = createQuestionFormDraft(form);
  draft.strict = { answer: { kind: "custom", text: "maybe" } };
  draft.commented = { comment: "Explain" };
  const result = prepareQuestionFormResponse(form, draft);
  expect(result).toEqual({
    status: "invalid",
    errors: {
      required: "This field is required. Enter or choose an answer.",
      strict: "Invalid custom answer.",
      commented: "Remove the comment or provide an answer.",
    },
  });
});

it("does not turn an unfinished numeric answer into a skip", () => {
  const form = validateQuestionForm({
    message: "Choose",
    requestedSchema: { fieldOrder: ["count"], properties: { count: { type: "number" } } },
  });
  const draft = createQuestionFormDraft(form);
  draft.count = { numericText: "" };
  expect(prepareQuestionFormResponse(form, draft)).toEqual({
    status: "invalid",
    errors: { count: "Enter a number or choose another answer." },
  });
});
