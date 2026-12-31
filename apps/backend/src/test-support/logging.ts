import { readdir } from "node:fs/promises";
import { join } from "node:path";

export async function payloadDirectory(root: string): Promise<string> {
  if (process.platform !== "linux") return root;
  const directories = (await readdir(root, { withFileTypes: true })).filter(
    (entry) => entry.isDirectory() && entry.name.startsWith("payload-"),
  );
  if (directories.length !== 1) throw new Error("Expected one private payload directory.");
  return join(root, directories[0]!.name);
}
