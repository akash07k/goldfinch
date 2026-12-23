import type { Static, TSchema } from "typebox";
import { Compile } from "typebox/compile";

const validators = new WeakMap<TSchema, ReturnType<typeof Compile<TSchema>>>();

// Stands in for TypeBox's `Value.Check`, which interprets the schema on every call
// and is too slow for large conversation states. Each schema is compiled once.
export const Value = {
  Check<Schema extends TSchema>(schema: Schema, value: unknown): value is Static<Schema> {
    let validator = validators.get(schema);
    if (!validator) validators.set(schema, (validator = Compile<TSchema>(schema)));
    return validator.Check(value);
  },
};
