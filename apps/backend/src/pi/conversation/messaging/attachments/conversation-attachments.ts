import {
  detectSupportedImageMimeTypeFromFile,
  type AgentSession,
} from "@earendil-works/pi-coding-agent";
import { readFile, stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import type { Attachment } from "contracts";

type Image = NonNullable<NonNullable<Parameters<AgentSession["prompt"]>[1]>["images"]>[number];

export async function prepareAttachments(attachments: Attachment[]) {
  const images: Image[] = [];
  const paths: string[] = [];
  for (const attachment of attachments) {
    if (attachment.type === "image") {
      images.push({ type: "image", data: attachment.data, mimeType: attachment.mimeType });
      continue;
    }
    const { path } = attachment;
    try {
      if (!isAbsolute(path)) throw new Error("The path is not absolute.");
      if (!(await stat(path)).isFile()) throw new Error("The path is not a file.");
      const mimeType = await detectSupportedImageMimeTypeFromFile(path);
      if (mimeType) {
        images.push({ type: "image", data: (await readFile(path)).toString("base64"), mimeType });
      } else {
        // A leading "/" would read as a slash command when the path starts the message.
        paths.push(/\s/u.test(path) || path.startsWith("/") ? `"${path}"` : path);
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(`Cannot read attachment "${path}": ${detail}`, { cause: error });
    }
  }
  return { images, paths };
}
