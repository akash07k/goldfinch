import { Type, type Static } from "@sinclair/typebox";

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
      data: Type.String({
        minLength: 4,
        pattern: "^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$",
      }),
    },
    { additionalProperties: false },
  ),
]);

export type Attachment = Static<typeof attachmentSchema>;
