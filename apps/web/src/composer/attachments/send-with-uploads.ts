import type { Attachment, PromptConversation } from "contracts";
import { sendConversation } from "../../conversation/conversation";
import { captureRequestOwner, HttpError, postJson, requestJson } from "../../platform/http";
import { randomId } from "../../platform/random-id";

export type ComposerAttachment = Attachment | { type: "upload"; file: File };
type Upload = { id: string; name: string };

export class UploadPreparationError extends Error {}
export class AcceptedSendError extends Error {}

export function sendWasRejected(failure: unknown) {
  return (
    failure instanceof UploadPreparationError ||
    (failure instanceof HttpError &&
      ((failure.status === 409 && failure.code === "prompt-rejected") ||
        (failure.status === 400 && failure.code === "invalid-request")))
  );
}

function message(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function keptUploads(uploads: Upload[]) {
  return uploads.length
    ? ` ${uploads.map((upload) => `${upload.name} (${upload.id})`).join(", ")} kept on the backend.`
    : "";
}

async function discardUploads(uploads: Upload[]) {
  const results = await Promise.allSettled(
    uploads.map(async (upload) => {
      const result = await requestJson(
        "/api/uploads/discard",
        "Cannot remove upload",
        postJson(upload),
      );
      if (typeof result !== "object" || result === null || !("ok" in result) || result.ok !== true)
        throw new Error("The backend did not confirm upload cleanup.");
    }),
  );
  return results.flatMap((result, index) =>
    result.status === "rejected"
      ? [`${uploads[index]!.name} (${uploads[index]!.id}): ${message(result.reason)}`]
      : [],
  );
}

export async function sendWithUploads(
  prompt: Omit<PromptConversation, "attachments">,
  attachments: ComposerAttachment[],
) {
  const uploaded: Upload[] = [];
  const prepared: Attachment[] = [];
  const ownerIsCurrent = captureRequestOwner();
  let pending: Upload | undefined;
  try {
    for (const attachment of attachments) {
      if (attachment.type !== "upload") {
        prepared.push(attachment);
        continue;
      }
      if (!ownerIsCurrent()) throw new Error("The backend connection changed during the send.");
      const upload = { id: randomId(), name: attachment.file.name || "Pasted file" };
      pending = upload;
      const query = new URLSearchParams(upload);
      const result = await requestJson(`/api/uploads?${query}`, "Cannot upload attachment", {
        method: "POST",
        headers: { "content-type": "application/octet-stream" },
        body: attachment.file,
      });
      if (
        typeof result !== "object" ||
        result === null ||
        !("path" in result) ||
        typeof result.path !== "string" ||
        !result.path
      )
        throw new Error("The backend returned an invalid upload path.");
      uploaded.push(upload);
      pending = undefined;
      prepared.push({ type: "file", path: result.path });
    }
    if (!ownerIsCurrent()) throw new Error("The backend connection changed during the send.");
  } catch (failure) {
    const canClean = ownerIsCurrent();
    const cleanup = canClean ? await discardUploads(uploaded) : [];
    const kept = canClean ? "" : keptUploads(uploaded);
    const uncertain = pending
      ? ` The upload ${pending.name} (${pending.id}) may remain on the backend.`
      : "";
    throw new UploadPreparationError(
      cleanup.length
        ? `${message(failure)}. No message was sent.${uncertain}${kept} Upload cleanup could not be confirmed: ${cleanup.join("; ")}.`
        : `${message(failure)}. No message was sent.${uncertain}${kept}`,
      { cause: failure },
    );
  }

  try {
    await sendConversation({ ...prompt, ...(prepared.length ? { attachments: prepared } : {}) });
    if (!ownerIsCurrent())
      throw new AcceptedSendError(
        `The backend accepted the message before the connection changed. Check the conversation before retrying.${uploaded.length ? " Uploaded files were kept on the backend." : ""}`,
      );
  } catch (failure) {
    if (failure instanceof AcceptedSendError) throw failure;
    if (!uploaded.length) throw failure;
    if (sendWasRejected(failure)) {
      if (!ownerIsCurrent())
        throw new UploadPreparationError(`${message(failure)}.${keptUploads(uploaded)}`, {
          cause: failure,
        });
      const cleanup = await discardUploads(uploaded);
      if (!cleanup.length) throw failure;
      throw new UploadPreparationError(
        `${message(failure)}. Upload cleanup could not be confirmed: ${cleanup.join("; ")}.`,
        { cause: failure },
      );
    }
    throw new Error(
      `${message(failure)}. Uploaded files were kept on the backend because the send outcome is uncertain.`,
      { cause: failure },
    );
  }
}
