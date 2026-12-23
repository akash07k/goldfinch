import type { TSchema } from "typebox";
import { Value } from "typebox/value";

export function firstSchemaError(schema: TSchema, value: unknown) {
  const [error] = Value.Errors(schema, value);
  if (!error) return undefined;
  return {
    keyword: error.keyword,
    path: error.instancePath,
    // A strict object reports each extra key as failing a `false` schema, and a
    // union reports its branches first.
    message:
      error.keyword === "boolean"
        ? "Unexpected property"
        : error.schemaPath.includes("/anyOf/")
          ? "Expected union value"
          : error.message,
  };
}
