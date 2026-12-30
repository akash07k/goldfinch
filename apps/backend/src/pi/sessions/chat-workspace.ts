import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { dirname, basename, join, resolve } from "node:path";
import { samePath } from "./manager";

export function createChatWorkspaces(dataRoot: string) {
  const root = resolve(dataRoot, "chats");
  return {
    isChat(cwd: string) {
      return (
        samePath(dirname(cwd), root) &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(basename(cwd))
      );
    },
    async create() {
      await mkdir(root, { recursive: true });
      const cwd = join(root, randomUUID());
      await mkdir(cwd);
      return cwd;
    },
  };
}
