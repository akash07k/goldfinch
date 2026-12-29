import { join } from "node:path";
import type { compileBackend } from "./compile";

export function packageResources(
  root: string,
  compiled: Awaited<ReturnType<typeof compileBackend>>,
  soundsName: string,
) {
  const pi = compiled.piDirectory;
  const themes = join(pi, "dist", "modes", "interactive", "theme");
  const exportHtml = join(pi, "dist", "core", "export-html");
  return [
    { name: soundsName, path: join(root, "apps", "desktop", "src-tauri", "sounds") },
    { name: join("pi", "llama-provider.js"), path: compiled.llama },
    { name: join("pi", "goldfinch-skills"), path: join(root, "apps", "backend", "skills") },
    { name: join("photon", "photon_rs_bg.wasm"), path: compiled.photon },
    ...["package.json", "README.md", "CHANGELOG.md", "docs", "examples", "schemas"].map((name) => ({
      name: join("pi", name),
      path: join(pi, name),
    })),
    ...["dark.json", "light.json"].map((name) => ({
      name: join("pi", "theme", name),
      path: join(themes, name),
    })),
    { name: join("pi", "assets"), path: join(pi, "dist", "modes", "interactive", "assets") },
    ...["template.html", "template.css", "template.js", "vendor"].map((name) => ({
      name: join("pi", "export-html", name),
      path: join(exportHtml, name),
    })),
  ];
}
