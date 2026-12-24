import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join, resolve } from "node:path";
import type { AgentSession } from "@earendil-works/pi-coding-agent";
import type { ExportSessionRequest } from "contracts";
import { isErrorCode, replaceFile } from "../../../storage/atomic-file";
import { exportHtmlFile } from "./html-exporter";
import { samePath } from "../../sessions/manager";

function exportLocation(path: string) {
  try {
    return realpathSync(path);
  } catch (error) {
    if (!isErrorCode(error, "ENOENT")) throw error;
  }
  try {
    return join(realpathSync(dirname(path)), basename(path));
  } catch (error) {
    if (!isErrorCode(error, "ENOENT")) throw error;
    return path;
  }
}

export function sameExportLocation(first: string, second: string) {
  return samePath(first, second) || samePath(exportLocation(first), exportLocation(second));
}

export function exportPath(cwd: string, request: ExportSessionRequest) {
  const path = resolve(cwd, request.path);
  if (extname(path).toLowerCase() !== `.${request.format}`)
    throw new Error(`Use a .${request.format} file for this export.`);
  return path;
}

export async function exportBranch(
  session: Pick<AgentSession, "exportToJsonl">,
  path: string,
  format: ExportSessionRequest["format"],
  overwrite: boolean,
) {
  const temporary = await mkdtemp(join(tmpdir(), "goldfinch-export-"));
  try {
    const jsonl = join(temporary, "session.jsonl");
    session.exportToJsonl(jsonl);
    const output = format === "html" ? join(temporary, "session.html") : jsonl;
    if (format === "html") await exportHtmlFile(jsonl, output);
    const contents = await readFile(output, "utf8");
    // Windows rejects creating a drive root even when it already exists.
    if (!existsSync(dirname(path))) await mkdir(dirname(path), { recursive: true });
    if (overwrite) await replaceFile(path, contents);
    else await writeFile(path, contents, { flag: "wx" });
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}
