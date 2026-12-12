import { expect, it } from "bun:test";
import { basename } from "node:path";
import { releaseAssetPaths } from "./assets";

it("includes the full first release and adds predecessor and delta assets when available", () => {
  const first = releaseAssetPaths("windows", "linux", "0.1.0").map((path) => basename(path));
  expect(first).toContain("Goldfinch-0.1.0-full.nupkg");
  expect(first).toContain("Goldfinch-backend-windows-x64.zip");
  expect(first).toContain("Goldfinch-backend-linux-x64.tar.gz");
  expect(first.some((name) => name.includes("-delta.nupkg"))).toBe(false);
  const later = releaseAssetPaths("windows", "linux", "0.2.0+build.1", "0.1.0").map((path) =>
    basename(path),
  );
  expect(later).toContain("Goldfinch-0.1.0-full.nupkg");
  expect(later).toContain("Goldfinch-0.2.0-delta.nupkg");
});
