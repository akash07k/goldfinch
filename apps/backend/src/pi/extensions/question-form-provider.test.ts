import { afterEach, expect, it } from "bun:test";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createQuestionFormTool } from "./question-form-tool";
import { createQuestionJournal } from "./question-journal";
import { createQuestionRequests } from "./question-requests";
import { cleanupFixtures, fixture } from "../test-fixture";

afterEach(cleanupFixtures);

it("translates the registered tool for strict and unsupported providers", async () => {
  const { root, manager } = await fixture();
  const questions = createQuestionRequests(createQuestionJournal(root), (error) => {
    throw error;
  });
  const tool = createQuestionFormTool(questions, manager.getSessionId(), () => {});
  const piRoot = dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent")));
  const modulePath = Bun.resolveSync("@earendil-works/pi-ai/api/google-shared", piRoot);
  const strictPath = Bun.resolveSync("@earendil-works/pi-ai/api/constrained-sampling", piRoot);
  const {
    makeStrictJsonSchema,
    resolveJsonSchemaStrictSampling,
  }: {
    makeStrictJsonSchema: (schema: typeof tool.parameters) => Record<string, unknown>;
    resolveJsonSchemaStrictSampling: (
      candidate: typeof tool,
      supported: boolean,
    ) => boolean | undefined;
  } = await import(strictPath);
  expect(makeStrictJsonSchema(tool.parameters)).toMatchObject({
    type: "object",
    required: ["message", "context", "fields"],
    additionalProperties: false,
  });
  expect(resolveJsonSchemaStrictSampling(tool, true)).toBe(true);
  expect(resolveJsonSchemaStrictSampling(tool, false)).toBeUndefined();
  const {
    convertTools,
    resolveGoogleFunctionCallingMode,
  }: {
    convertTools: (
      tools: (typeof tool)[],
      useParameters: boolean,
      supportsStrictMode: boolean,
    ) => { functionDeclarations: { parametersJsonSchema: unknown }[] }[];
    resolveGoogleFunctionCallingMode: (
      tools: (typeof tool)[],
      choice: string | undefined,
      supportsStrictMode: boolean,
    ) => string | undefined;
  } = await import(modulePath);
  const strict = convertTools([tool], false, true)[0]!.functionDeclarations[0]!
    .parametersJsonSchema;
  const fallback = convertTools([tool], false, false)[0]!.functionDeclarations[0]!
    .parametersJsonSchema;
  const strictJson = JSON.stringify(strict);
  const fallbackJson = JSON.stringify(fallback);
  expect(strict).toMatchObject({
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
  expect(fallback).toMatchObject({
    required: ["message", "fields"],
    properties: {
      context: { type: "string" },
      fields: { items: { properties: { context: { type: "string" } } } },
    },
  });
  expect(strictJson).not.toContain('"patternProperties"');
  expect(strictJson).toContain('"required":["key","kind","title","description","context"');
  expect(fallbackJson).toContain('"required":["key","kind"]');
  const ordinaryTool = { ...tool, name: "other", constrainedSampling: false as const };
  expect(resolveGoogleFunctionCallingMode([ordinaryTool], undefined, true)).toBeUndefined();
  expect(resolveGoogleFunctionCallingMode([ordinaryTool, tool], undefined, true)).toBe("VALIDATED");
  expect(resolveGoogleFunctionCallingMode([tool], undefined, false)).toBeUndefined();
  expect(resolveGoogleFunctionCallingMode([tool], "any", true)).toBe("ANY");
});
