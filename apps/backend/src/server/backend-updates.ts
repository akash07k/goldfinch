import { Hono } from "hono";
import { parseVersion, versionFromTag } from "contracts";

const releaseUrl = "https://api.github.com/repos/akash07k/goldfinch/releases?per_page=100";

function isPrerelease(version: string) {
  return version.split("+", 1)[0]!.includes("-");
}

function standaloneAsset() {
  if (process.arch !== "x64") throw new Error("No standalone package is available for this CPU.");
  if (process.platform === "win32") return "Goldfinch-backend-windows-x64.zip";
  if (process.platform === "linux") return "Goldfinch-backend-linux-x64.tar.gz";
  throw new Error("No standalone package is available for this operating system.");
}

function selectRelease(value: unknown, installed: string, includePrerelease: boolean) {
  if (!Array.isArray(value)) throw new Error("GitHub returned an invalid release list.");
  const asset = standaloneAsset();
  let newest: { version: string; notes: string } | undefined;
  for (const entry of value) {
    if (
      typeof entry !== "object" ||
      entry === null ||
      typeof entry.tag_name !== "string" ||
      typeof entry.draft !== "boolean" ||
      typeof entry.prerelease !== "boolean" ||
      (entry.body != null && typeof entry.body !== "string") ||
      !Array.isArray(entry.assets) ||
      !entry.assets.every(
        (item: unknown) =>
          typeof item === "object" &&
          item !== null &&
          "name" in item &&
          typeof item.name === "string",
      )
    ) {
      throw new Error("GitHub returned an invalid release.");
    }
    const version = versionFromTag(entry.tag_name);
    if (
      entry.draft ||
      !version ||
      (!includePrerelease && (entry.prerelease || isPrerelease(version))) ||
      !entry.assets.some((item: { name: string }) => item.name === asset) ||
      Bun.semver.order(version, installed) <= 0
    )
      continue;
    if (!newest || Bun.semver.order(version, newest.version) > 0) {
      newest = { version, notes: entry.body ?? "" };
    }
  }
  return newest;
}

export function backendUpdates(
  installed: string,
  standalone: boolean,
  fetchReleases: () => Promise<Response> = () =>
    fetch(releaseUrl, {
      headers: { accept: "application/vnd.github+json" },
      signal: AbortSignal.timeout(8_000),
    }),
) {
  const app = new Hono();
  let includePrerelease = isPrerelease(installed);
  let revision = 0;
  const state = () =>
    standalone
      ? { target: "standalone" as const, includePrerelease }
      : { target: "desktop" as const };
  app.get("/", (context) => context.json(state()));
  app.post("/:action", async (context) => {
    if (!standalone)
      return context.json(
        { error: { code: "desktop-owned", message: "Update this backend with its desktop." } },
        409,
      );
    const action = context.req.param("action");
    if (action !== "channel" && action !== "check") return context.notFound();
    let input: unknown;
    try {
      input = await context.req.json();
    } catch {
      return context.json(
        { error: { code: "invalid-request", message: "Invalid backend update request." } },
        400,
      );
    }
    if (
      typeof input !== "object" ||
      input === null ||
      !("includePrerelease" in input) ||
      typeof input.includePrerelease !== "boolean"
    )
      return context.json(
        { error: { code: "invalid-request", message: "Invalid backend update channel." } },
        400,
      );
    if (action === "channel") {
      if (includePrerelease !== input.includePrerelease) revision++;
      includePrerelease = input.includePrerelease;
      return context.json(state());
    }
    const conflict = () =>
      context.json(
        {
          error: {
            code: "channel-changed",
            message: "The backend update channel changed. Check again.",
          },
        },
        409,
      );
    if (input.includePrerelease !== includePrerelease) return conflict();
    const startingRevision = revision;
    try {
      parseVersion(installed);
      const response = await fetchReleases();
      if (!response.ok) throw new Error(`GitHub returned HTTP ${response.status}.`);
      const release = selectRelease(await response.json(), installed, includePrerelease);
      if (startingRevision !== revision) return conflict();
      return context.json(release ? { status: "available", ...release } : { status: "none" });
    } catch (error) {
      const detail = error instanceof Error ? error.message : "Unknown error.";
      return context.json(
        {
          error: {
            code: "update-check-failed",
            message: `Cannot check GitHub releases: ${detail}`,
          },
        },
        502,
      );
    }
  });
  return app;
}
