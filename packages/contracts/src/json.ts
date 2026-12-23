import { Type } from "typebox";

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

// TypeBox infers cyclic schemas only a few levels deep, so the recursive type is stated here.
export const json = Type.Unsafe<Json>(
  Type.Cyclic(
    {
      Json: Type.Union([
        Type.Null(),
        Type.Boolean(),
        Type.Number(),
        Type.String(),
        Type.Array(Type.Ref("Json")),
        Type.Record(Type.String(), Type.Ref("Json")),
      ]),
    },
    "Json",
  ),
);
