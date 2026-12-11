import { expect, it } from "vite-plus/test";
import {
  validateQuestionForm,
  validateQuestionFormRequest,
  validateQuestionFormResponse,
  validateQuestionFormSubmission,
  validateQuestionFormSubmissionResult,
  questionFormOptions,
} from "./question-form.js";

it("preserves host-shaped fields, labels, defaults, and extensions", () => {
  const form = {
    message: "Choose",
    requestedSchema: {
      fieldOrder: [
        "text",
        "choice",
        "labeled",
        "multiple",
        "labeledMultiple",
        "flag",
        "number",
        "integer",
        "line\nbreak",
      ],
      properties: {
        text: { type: "string", title: "Text", description: "Details", default: "" },
        choice: {
          type: "string",
          enum: ["a", "b"],
          enumNames: ["First", "Second"],
          default: "a",
          optionMetadata: [{ value: "b", description: "Other", recommended: true }],
          allowComment: true,
        },
        labeled: { type: "string", oneOf: [{ const: "a", title: "A" }] },
        multiple: { type: "array", items: { type: "string", enum: ["a"] }, default: [] },
        labeledMultiple: {
          type: "array",
          items: { type: "string", anyOf: [{ const: "a", title: "A" }] },
        },
        flag: { type: "boolean", default: false },
        number: { type: "number", default: 0 },
        integer: { type: "integer", default: 0 },
        "line\nbreak": { type: "string" },
      },
    },
  };
  expect(validateQuestionForm(form)).toEqual(form);
});

it("preserves selected values, custom text, empty values, and skips", () => {
  const form = validateQuestionForm({
    message: "Choose",
    requestedSchema: {
      fieldOrder: ["choice", "multiple", "flag", "number", "text", "skipped"],
      properties: {
        choice: { type: "string", enum: ["a"], allowComment: true },
        multiple: { type: "array", items: { type: "string", enum: ["a"] } },
        flag: { type: "boolean" },
        number: { type: "integer" },
        text: { type: "string" },
        skipped: { type: "string" },
      },
    },
  });
  const response = {
    outcome: "answered",
    answers: {
      choice: { kind: "selected", value: "a", comment: "why" },
      multiple: { kind: "multi", values: [], custom: "" },
      flag: { kind: "value", value: false },
      number: { kind: "custom", text: "about five" },
      text: { kind: "value", value: "" },
      skipped: { kind: "skipped" },
    },
  };
  expect(validateQuestionFormResponse(form, response)).toEqual(response);
  expect(validateQuestionFormResponse(form, { outcome: "declined" })).toEqual({
    outcome: "declined",
  });
});

it("rejects malformed schemas instead of dropping their meaning", () => {
  for (const field of [
    { type: "string", enum: ["a", "a"] },
    { type: "string", enum: ["a"], enumNames: [] },
    { type: "string", oneOf: [{ const: "a", title: "A", extra: true }] },
    { type: "string", enum: ["a"], optionMetadata: [{ value: "missing" }] },
    { type: "number", minimum: 1 },
  ]) {
    expect(() =>
      validateQuestionForm({
        message: "Choose",
        requestedSchema: { fieldOrder: ["field"], properties: { field } },
      }),
    ).toThrow();
  }
});

it("applies opted-in strict and required rules and rejects mismatched answers", () => {
  const form = validateQuestionForm({
    message: "Choose",
    requestedSchema: {
      fieldOrder: ["choice", "number"],
      properties: {
        choice: { type: "string", enum: ["a"], validation: { required: true, strict: true } },
        number: { type: "integer", validation: { strict: true } },
      },
    },
  });
  for (const answers of [
    { choice: { kind: "skipped" }, number: { kind: "value", value: 0 } },
    { choice: { kind: "custom", text: "a" }, number: { kind: "value", value: 0 } },
    { choice: { kind: "selected", value: "b" }, number: { kind: "value", value: 0 } },
    { choice: { kind: "selected", value: "a" }, number: { kind: "custom", text: "0" } },
    { choice: { kind: "selected", value: "a" }, number: { kind: "value", value: 0.5 } },
    { choice: { kind: "selected", value: "a", custom: "b" }, number: { kind: "value", value: 0 } },
  ]) {
    expect(() => validateQuestionFormResponse(form, { outcome: "answered", answers })).toThrow();
  }
});

it("preserves permissive custom answers and rejects unknown response keys", () => {
  const form = validateQuestionForm({
    message: "Choose",
    requestedSchema: {
      fieldOrder: ["choice", "flag", "number"],
      properties: {
        choice: { type: "string", oneOf: [{ const: "a", title: "A" }] },
        flag: { type: "boolean" },
        number: { type: "number" },
      },
    },
  });
  const answers = {
    choice: { kind: "custom", text: "" },
    flag: { kind: "custom", text: "sometimes" },
    number: { kind: "value", value: 0 },
  };
  expect(validateQuestionFormResponse(form, { outcome: "answered", answers })).toEqual({
    outcome: "answered",
    answers,
  });
  expect(() =>
    validateQuestionFormResponse(form, {
      outcome: "answered",
      answers: { ...answers, extra: { kind: "skipped" } },
    }),
  ).toThrow();
});

it("preserves multiple unlisted defaults in permissive multi-select fields", () => {
  const form = validateQuestionForm({
    message: "Choose",
    requestedSchema: {
      fieldOrder: ["tags"],
      properties: {
        tags: {
          type: "array",
          items: { type: "string", enum: ["a"] },
          default: ["first", "second"],
        },
      },
    },
  });
  const response = {
    outcome: "answered",
    answers: { tags: { kind: "multi", values: ["first", "second"], custom: "third" } },
  };
  expect(validateQuestionFormResponse(form, response)).toEqual(response);
});

it("preserves request and submission identities and explicit outcomes", () => {
  const form = { message: "Choose", requestedSchema: { fieldOrder: [], properties: {} } };
  const request = {
    method: "question-form" as const,
    id: "request",
    sessionId: "session",
    toolCallId: "tool-call",
    form,
  };
  const submission = {
    sessionId: "session",
    id: "request",
    submissionId: "submission",
    response: { outcome: "answered" as const, answers: {} },
  };
  expect(validateQuestionFormRequest(request)).toEqual(request);
  expect(validateQuestionFormSubmission(submission)).toEqual(submission);
  for (const status of ["accepted", "settled", "interrupted", "unknown"] as const) {
    expect(validateQuestionFormSubmissionResult({ status })).toEqual({ status });
  }
  expect(() => validateQuestionFormSubmission({ ...submission, submissionId: "" })).toThrow();
  expect(() => validateQuestionFormSubmissionResult({ status: "expired" })).toThrow();
});

it("preserves option values, labels, and independent recommendation metadata", () => {
  const form = validateQuestionForm({
    message: "Choose",
    requestedSchema: {
      fieldOrder: ["theme", "tags"],
      properties: {
        theme: {
          type: "string",
          enum: ["navy", "cream"],
          enumNames: ["Dark blue", "Light cream"],
          default: "cream",
          optionMetadata: [{ value: "navy", recommended: true, description: "Dark" }],
        },
        tags: {
          type: "array",
          items: { type: "string", anyOf: [{ const: "ui", title: "Interface" }] },
        },
      },
    },
  });
  expect(questionFormOptions(form.requestedSchema.properties.theme!)).toEqual([
    { value: "navy", label: "Dark blue", recommended: true, description: "Dark" },
    { value: "cream", label: "Light cream" },
  ]);
  expect(questionFormOptions(form.requestedSchema.properties.tags!)).toEqual([
    { value: "ui", label: "Interface" },
  ]);
});
