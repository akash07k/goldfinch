import { expect, it } from "bun:test";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { questionFormSchema, validateQuestionForm } from "contracts";

it("preserves question fields through Pi's Google schema translation", async () => {
  const modulePath = Bun.resolveSync(
    "@earendil-works/pi-ai/api/google-shared",
    dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"))),
  );
  const {
    convertTools,
  }: {
    convertTools: (
      tools: { name: string; description: string; parameters: typeof questionFormSchema }[],
      useParameters: boolean,
    ) => { functionDeclarations: { parametersJsonSchema: unknown }[] }[];
  } = await import(modulePath);
  const declarations = convertTools(
    [{ name: "ask_user", description: "Ask a question", parameters: questionFormSchema }],
    false,
  );
  const schema = JSON.stringify(declarations[0]!.functionDeclarations[0]!.parametersJsonSchema);
  expect(schema).toContain('"patternProperties"');
  expect(schema).toContain('"enum":["string"]');
  expect(schema).toContain('"oneOf"');
  expect(schema).toContain('"anyOf"');

  const form = validateQuestionForm({
    message: "Choose",
    requestedSchema: {
      fieldOrder: ["choice"],
      properties: {
        choice: { type: "string", oneOf: [{ const: "value", title: "Label" }] },
      },
    },
  });
  expect(validateQuestionForm(JSON.parse(JSON.stringify(form)))).toEqual(form);
});
