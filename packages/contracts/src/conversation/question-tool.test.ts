import { expect, it } from "vite-plus/test";
import { prepareQuestionToolArguments, questionFormFromToolArguments } from "./question-tool.js";
import {
  questionFormOptions,
  validateQuestionForm,
  validateQuestionFormResponse,
} from "./question-form.js";

it("preserves ordered keys, labels, metadata, and typed defaults", () => {
  const form = questionFormFromToolArguments({
    message: "Choose",
    fields: [
      {
        key: "2",
        kind: "single",
        title: "Theme",
        options: [{ value: "navy", label: "Dark blue", description: "Dark", recommended: true }],
        defaultValue: "navy",
        allowComment: true,
        required: true,
      },
      { key: "__proto__", kind: "text", defaultValue: "" },
      { key: "1", kind: "boolean", defaultValue: false },
      { key: "count", kind: "integer", defaultValue: 0 },
      { key: "tags", kind: "multi", options: [], defaultValues: [] },
    ],
  });
  expect(form.requestedSchema.fieldOrder).toEqual(["2", "__proto__", "1", "count", "tags"]);
  const fields = form.requestedSchema.properties;
  expect(Object.hasOwn(fields, "__proto__")).toBe(true);
  expect(fields.__proto__).toEqual({ type: "string", default: "" });
  expect(fields["1"]).toEqual({ type: "boolean", default: false });
  expect(fields.count).toEqual({ type: "integer", default: 0 });
  expect(fields.tags).toMatchObject({ type: "array", default: [] });
  expect(fields["2"]).toMatchObject({
    type: "string",
    title: "Theme",
    allowComment: true,
    validation: { required: true },
    default: "navy",
  });
  expect(questionFormOptions(fields["2"]!)).toEqual([
    { value: "navy", label: "Dark blue", description: "Dark", recommended: true },
  ]);
  const answers = Object.fromEntries(
    form.requestedSchema.fieldOrder.map((key) => [
      key,
      key === "2" ? { kind: "selected", value: "navy" } : { kind: "skipped" },
    ]),
  );
  expect(validateQuestionFormResponse(form, { outcome: "answered", answers })).toEqual({
    outcome: "answered",
    answers,
  });
  expect(() =>
    validateQuestionForm({
      ...form,
      requestedSchema: { ...form.requestedSchema, fieldOrder: ["2", "2"] },
    }),
  ).toThrow("Question field order");
});

it("treats null optional values as absent without losing empty values", () => {
  const input = {
    message: "Choose",
    context: null,
    fields: [
      {
        key: "a",
        kind: "single",
        title: null,
        context: null,
        defaultValue: "",
        options: [{ value: "", label: "", description: null, recommended: null }],
        defaultValues: null,
        allowComment: false,
        required: null,
        strict: null,
      },
    ],
  };
  expect(prepareQuestionToolArguments(input)).toEqual({
    message: "Choose",
    fields: [
      {
        key: "a",
        kind: "single",
        defaultValue: "",
        options: [{ value: "", label: "" }],
        allowComment: false,
      },
    ],
  });
  expect(questionFormFromToolArguments(input).requestedSchema.properties.a).toMatchObject({
    type: "string",
    default: "",
    allowComment: false,
  });
});

it("preserves form and field context through the validated question form", () => {
  const form = questionFormFromToolArguments({
    message: "Choose",
    context: "Background **details**",
    fields: [{ key: "choice", kind: "text", context: "Field details" }],
  });
  expect(validateQuestionForm(form)).toEqual(form);
  expect(form.context).toBe("Background **details**");
  expect(form.requestedSchema.properties.choice?.context).toBe("Field details");
  expect(() =>
    questionFormFromToolArguments({ message: "Choose", context: false, fields: [] }),
  ).toThrow();
  expect(() =>
    questionFormFromToolArguments({
      message: "Choose",
      fields: [{ key: "choice", kind: "text", context: 1 }],
    }),
  ).toThrow();
});

it("rejects malformed, duplicate, inconsistent, and coercible arguments", () => {
  for (const fields of [
    [
      { key: "a", kind: "text" },
      { key: "a", kind: "text" },
    ],
    [{ key: "a", kind: "text", title: 0 }],
    [{ key: "a", kind: "text", defaultValue: false }],
    [{ key: "a", kind: "number", defaultValue: "" }],
    [{ key: "a", kind: "integer", defaultValue: 3.5 }],
    [{ key: "a", kind: "text", options: [] }],
    [{ key: "a", kind: "single" }],
    [{ key: "a", kind: "multi", options: [], defaultValue: "x" }],
    [
      {
        key: "a",
        kind: "single",
        options: [
          { value: "a", label: "A" },
          { value: "a", label: "B" },
        ],
      },
    ],
    [{ key: "a", kind: "text", unexpected: null }],
    [{ key: null, kind: "text" }],
  ]) {
    expect(() => questionFormFromToolArguments({ message: "Choose", fields })).toThrow();
  }
});
