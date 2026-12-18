import { join } from "node:path";

export function archiveTar() {
  if (process.platform !== "win32") return "tar";
  const systemRoot = process.env.SystemRoot;
  if (!systemRoot) throw new Error("SystemRoot is required to locate Windows tar.");
  return join(systemRoot, "System32", "tar.exe");
}
