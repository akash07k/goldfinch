import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

type Exporter = (inputPath: string, outputPath: string) => Promise<string>;
let bundledExporter: Exporter | undefined;

export function setBundledHtmlExporter(exporter: Exporter) {
  bundledExporter = exporter;
}

export async function exportHtmlFile(inputPath: string, outputPath: string) {
  let exporter = bundledExporter;
  if (!exporter) {
    const pi = dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent")));
    const module: unknown = await import(
      pathToFileURL(join(pi, "core", "export-html", "index.js")).href
    );
    if (
      !module ||
      typeof module !== "object" ||
      !("exportFromFile" in module) ||
      typeof module.exportFromFile !== "function"
    )
      throw new Error("Pi's HTML exporter is unavailable or incompatible.");
    exporter = module.exportFromFile as Exporter;
  }
  await exporter(inputPath, outputPath);
}
