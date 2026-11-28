import type { Attachment } from "contracts";
import { clipboardFiles, hasDesktop, type ClipboardFile } from "../../platform/platform";

type Item = { label: string; size: number | null; attachment: Attachment };
type ImageType = Extract<Attachment, { type: "image" }>["mimeType"];

function imageType(type: string): ImageType | undefined {
  switch (type) {
    case "image/png":
    case "image/jpeg":
    case "image/gif":
    case "image/webp":
    case "image/bmp":
      return type;
  }
}

function readImage(file: File, mimeType: ImageType): Promise<Item> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () =>
      reject(new Error(`Cannot read pasted image ${file.name || "(unnamed)"}.`));
    reader.onabort = () => reject(new Error("Reading a pasted image was canceled."));
    reader.onload = () => {
      const data = typeof reader.result === "string" ? reader.result.split(",")[1] : undefined;
      if (!data) {
        reject(new Error(`Cannot read pasted image ${file.name || "(unnamed)"}.`));
        return;
      }
      resolve({
        label: file.name || "Pasted image",
        size: file.size,
        attachment: { type: "image", mimeType, data },
      });
    };
    reader.readAsDataURL(file);
  });
}

export async function readClipboardAttachments(files: File[]) {
  const imageFiles = files.filter((file) => imageType(file.type));
  const pathsPromise = hasDesktop()
    ? clipboardFiles(imageFiles.map((file) => file.name))
    : Promise.resolve([]);
  const hashesPromise = Promise.allSettled(
    imageFiles.map(async (file) => {
      const bytes = await file.arrayBuffer();
      const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
      return Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join("");
    }),
  );
  const imagesPromise = Promise.allSettled(
    imageFiles.map((file) => {
      const type = imageType(file.type);
      return type
        ? readImage(file, type)
        : Promise.reject(new Error(`Unsupported pasted image type: ${file.type}.`));
    }),
  );
  const [pathsResult, images, hashes] = await Promise.all([
    pathsPromise.then(
      (paths) => ({ paths, error: "" }),
      (failure: unknown): { paths: ClipboardFile[]; error: string } => ({
        paths: [],
        error: failure instanceof Error ? failure.message : String(failure),
      }),
    ),
    imagesPromise,
    hashesPromise,
  ]);
  const items: Item[] = pathsResult.paths.map(({ path, size }) => ({
    label: path.split(/[\\/]/u).at(-1) || path,
    size,
    attachment: { type: "file", path },
  }));
  const errors = pathsResult.error ? [pathsResult.error] : [];
  const matchedPaths = new Set<number>();
  const warnings: string[] = [];
  for (const [index, file] of imageFiles.entries()) {
    const hash = hashes[index];
    if (hash?.status === "rejected")
      errors.push(
        `Cannot compare pasted ${file.name || "file"}: ${hash.reason instanceof Error ? hash.reason.message : String(hash.reason)}`,
      );
    const name = file.name.toLowerCase();
    const match = pathsResult.paths.findIndex(
      (candidate, candidateIndex) =>
        !matchedPaths.has(candidateIndex) &&
        candidate.path.split(/[\\/]/u).at(-1)?.toLowerCase() === name &&
        hash?.status === "fulfilled" &&
        candidate.digest === hash.value,
    );
    if (match >= 0) matchedPaths.add(match);
    const image = images[index];
    if (image?.status === "fulfilled" && match < 0) items.push(image.value);
    else if (image?.status === "rejected")
      errors.push(image.reason instanceof Error ? image.reason.message : String(image.reason));
  }
  const names = new Set(
    pathsResult.paths.map(({ path }) => path.split(/[\\/]/u).at(-1)?.toLowerCase()),
  );
  const otherFiles = files.filter((file) => !imageType(file.type));
  if (otherFiles.some((file) => !names.has(file.name.toLowerCase())))
    errors.push("Some pasted files have no accessible file path.");
  const otherNames = new Set(otherFiles.map((file) => file.name.toLowerCase()));
  if (
    pathsResult.paths.some(
      ({ path }, index) =>
        !matchedPaths.has(index) &&
        !otherNames.has(path.split(/[\\/]/u).at(-1)?.toLowerCase() ?? ""),
    )
  )
    warnings.push(
      "Some file paths could not be matched to the pasted content. The clipboard may have changed; review the attachments.",
    );
  for (const candidate of pathsResult.paths) {
    if (candidate.sizeError)
      warnings.push(`Size unavailable for ${candidate.path}: ${candidate.sizeError}.`);
    if (candidate.comparisonError)
      warnings.push(
        `Cannot compare ${candidate.path}: ${candidate.comparisonError}. Review the attachments.`,
      );
  }
  return { items, errors, warnings };
}
