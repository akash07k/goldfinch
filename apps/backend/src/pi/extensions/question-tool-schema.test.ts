import { expect, it } from "bun:test";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  prepareQuestionToolArguments,
  questionFormFromToolArguments,
  questionToolSchema,
} from "contracts";

const piRoot = dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent")));

it("uses Pi's strict converter and accepts its nullable argument shape", async () => {
  const modulePath = Bun.resolveSync("@earendil-works/pi-ai/api/constrained-sampling", piRoot);
  const {
    makeStrictJsonSchema,
    resolveJsonSchemaStrictSampling,
  }: {
    makeStrictJsonSchema: (schema: typeof questionToolSchema) => Record<string, unknown>;
    resolveJsonSchemaStrictSampling: (tool: object, supported: boolean) => boolean | undefined;
  } = await import(modulePath);
  const tool = {
    name: "ask_user",
    description: "Ask a question",
    parameters: questionToolSchema,
    constrainedSampling: { type: "json_schema", strict: "prefer" },
  };
  expect(makeStrictJsonSchema(tool.parameters)).toMatchObject({
    type: "object",
    additionalProperties: false,
    required: ["message", "context", "fields"],
    properties: {
      context: { anyOf: [{ type: "string" }, { type: "null" }] },
      fields: {
        items: {
          properties: { context: { anyOf: [{ type: "string" }, { type: "null" }] } },
        },
      },
    },
  });
  expect(resolveJsonSchemaStrictSampling(tool, true)).toBe(true);
  expect(resolveJsonSchemaStrictSampling(tool, false)).toBeUndefined();

  const validationPath = Bun.resolveSync("@earendil-works/pi-ai/utils/validation", piRoot);
  const {
    validateToolArguments,
  }: {
    validateToolArguments: (tool: object, call: object) => unknown;
  } = await import(validationPath);
  const raw = {
    message: "Choose",
    context: null,
    fields: [
      {
        key: "flag",
        kind: "boolean",
        title: null,
        description: null,
        context: null,
        options: null,
        defaultValue: false,
        defaultValues: null,
        allowComment: null,
        required: null,
        strict: null,
      },
    ],
  };
  const prepared = prepareQuestionToolArguments(raw);
  const validated = validateToolArguments(tool, { name: "ask_user", arguments: prepared });
  expect(questionFormFromToolArguments(validated).requestedSchema.properties.flag).toEqual({
    type: "boolean",
    default: false,
  });
  const withContext = prepareQuestionToolArguments({
    ...raw,
    context: "Form context",
    fields: [{ ...raw.fields[0], context: "Field context" }],
  });
  const contextualForm = questionFormFromToolArguments(
    validateToolArguments(tool, { name: "ask_user", arguments: withContext }),
  );
  expect(contextualForm.context).toBe("Form context");
  expect(contextualForm.requestedSchema.properties.flag?.context).toBe("Field context");
  expect(() =>
    prepareQuestionToolArguments({
      message: "Choose",
      fields: [{ key: "value", kind: "text", title: 0 }],
    }),
  ).toThrow();
});
