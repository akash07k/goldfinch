import { join } from "node:path";
import { parseVersion } from "./notes";

export function releaseAssetPaths(
  windows: string,
  linux: string,
  version: string,
  previous?: string,
) {
  parseVersion(version);
  if (previous) parseVersion(previous);
  const currentName = version.split("+")[0];
  return [
    join(windows, "releases.win.json"),
    join(windows, "Goldfinch-win-Portable.zip"),
    join(windows, `Goldfinch-${currentName}-full.nupkg`),
    ...(previous
      ? [
          join(windows, `Goldfinch-${previous.split("+")[0]}-full.nupkg`),
          join(windows, `Goldfinch-${currentName}-delta.nupkg`),
        ]
      : []),
    join(windows, "Goldfinch-backend-windows-x64.zip"),
    join(linux, "Goldfinch-backend-linux-x64.tar.gz"),
  ];
}
