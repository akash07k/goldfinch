import { afterEach, expect, it } from "bun:test";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { testTempRoot } from "../test-temp";
import { compactDiagnosticsMaps } from "./diagnostics-map";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true });
});

it("retains mappings without source content or original map files", async () => {
  const root = await mkdtemp(join(testTempRoot(), "goldfinch-map-test-"));
  roots.push(root);
  const assets = join(root, "frontend", "assets");
  const output = join(root, "app", "diagnostics-map.json");
  await mkdir(assets, { recursive: true });
  const mapPath = join(assets, "index.js.map");
  await writeFile(
    mapPath,
    JSON.stringify({
      version: 3,
      sources: ["../src/main.ts"],
      sourcesContent: ["private source"],
      names: ["private name"],
      mappings: "AAAA",
    }),
  );
  await compactDiagnosticsMaps(join(root, "frontend"), output);
  expect(await Bun.file(mapPath).exists()).toBe(false);
  const content = await readFile(output, "utf8");
  expect(JSON.parse(content)).toEqual({
    formatVersion: 1,
    assets: [
      {
        asset: "/assets/index.js",
        version: 3,
        sources: ["../src/main.ts"],
        mappings: "AAAA",
      },
    ],
  });
  expect(content).not.toContain("private source");
  expect(content).not.toContain("private name");
});

it("rejects machine-specific source paths without deleting generated maps", async () => {
  const root = await mkdtemp(join(testTempRoot(), "goldfinch-map-test-"));
  roots.push(root);
  const frontend = join(root, "frontend");
  await mkdir(frontend);
  const mapPath = join(frontend, "index.js.map");
  await writeFile(
    mapPath,
    JSON.stringify({
      version: 3,
      sources: ["C:\\private\\source.ts"],
      mappings: "AAAA",
    }),
  );
  await expect(compactDiagnosticsMaps(frontend, join(root, "out.json"))).rejects.toThrow(
    "Invalid frontend source map",
  );
  expect(await Bun.file(mapPath).exists()).toBe(true);
});
