import { Type, type Static } from "typebox";

export const attachmentSchema = Type.Union([
  Type.Object(
    { type: Type.Literal("file"), path: Type.String({ minLength: 1 }) },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      type: Type.Literal("image"),
      mimeType: Type.Union([
        Type.Literal("image/png"),
        Type.Literal("image/jpeg"),
        Type.Literal("image/gif"),
        Type.Literal("image/webp"),
        Type.Literal("image/bmp"),
      ]),
      // A repeated group overflows the regex engine on large images, so check the
      // four-character alignment separately.
      data: Type.Refine(
        Type.String({ minLength: 4, pattern: "^[A-Za-z0-9+/]*={0,2}$" }),
        (data) => data.length % 4 === 0,
      ),
    },
    { additionalProperties: false },
  ),
]);

export type Attachment = Static<typeof attachmentSchema>;
