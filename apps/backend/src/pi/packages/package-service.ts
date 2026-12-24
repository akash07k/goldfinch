import { createHash, randomUUID } from "node:crypto";
import type {
  NotificationDraft,
  PackageInspection,
  PackageManagerRequest,
  PackageOperation,
} from "contracts";
import { piOffline } from "../offline";
import { isProjectTrusted } from "../project-trust";
import { createPackageContext } from "./package-context";

type Mutation = Exclude<PackageManagerRequest, { action: "inspect" }>;
type Target = PackageManagerRequest["target"];
type Context = Awaited<ReturnType<typeof createPackageContext>>;

class UpdateUncertainError extends Error {}

const offlineUpdateMessage = "Pi is offline. No packages were updated.";

function localSource(source: string) {
  return !["npm:", "git:", "github:", "http:", "https:", "ssh:", "builtin:"].some((prefix) =>
    source.startsWith(prefix),
  );
}

function revision(context: Context, cwd?: string) {
  return createHash("sha256")
    .update(
      JSON.stringify({
        cwd,
        trusted: context.projectTrusted,
        personal: context.settings.getGlobalSettings().packages ?? [],
        project: context.settings.getProjectSettings().packages ?? [],
      }),
    )
    .digest("hex");
}

function inspection(target: Target, cwd: string | undefined, context: Context): PackageInspection {
  return {
    target,
    projectTrusted: context.projectTrusted,
    revision: revision(context, cwd),
    offline: piOffline(),
    packages: context.manager.listConfiguredPackages(),
  };
}

export function createPackageService(
  agentDir: string,
  record: (entry: NotificationDraft) => void,
  open = createPackageContext,
) {
  let operation: PackageOperation | null = null;
  let pending: Promise<void> | undefined;
  let closed = false;
  let blocked = false;

  async function inspect(target: Target, cwd?: string, sessionTrust?: boolean) {
    return inspection(target, cwd, await open(agentDir, cwd, sessionTrust));
  }

  function start(
    request: Mutation,
    cwd: string | undefined,
    sessionTrust: () => boolean | undefined,
    assertCurrent: () => void,
    // Checked after the file change, when another conversation may be shown.
    assertSaveable = assertCurrent,
  ) {
    if (closed) throw new Error("Package management is closed.");
    if (blocked)
      throw new Error(
        "A previous update may still be running. Check package processes and files before restarting the backend.",
      );
    if (pending) throw new Error("A package operation is already running.");
    const current: PackageOperation = {
      id: randomUUID(),
      action: request.action,
      status: "running",
      message: "",
      progress: [],
    };
    operation = current;
    pending = run(request, cwd, sessionTrust, assertCurrent, assertSaveable, current)
      .then(
        (message) => {
          current.status = "complete";
          current.message = message;
          record({
            source: "backend",
            kind: message === offlineUpdateMessage ? "info" : "completion",
            message:
              message === offlineUpdateMessage
                ? message
                : `Pi package ${request.action} completed.`,
          });
        },
        (error: unknown) => {
          current.status = error instanceof UpdateUncertainError ? "uncertain" : "failed";
          if (current.status === "uncertain") blocked = true;
          const detail = error instanceof Error ? error.message : String(error);
          current.message =
            current.status === "uncertain"
              ? `Pi package update failed: ${detail.replace(/\.$/, "")}. Other updates may still be running. Package operations are blocked; check package processes and files before restarting the backend.`
              : `Pi package ${request.action} failed: ${detail}`;
          record({
            source: "backend",
            kind: "error",
            message: `Pi package ${request.action} failed. Check the manager for details.`,
          });
        },
      )
      .finally(() => {
        pending = undefined;
      });
    return current;
  }

  async function run(
    request: Mutation,
    cwd: string | undefined,
    sessionTrust: () => boolean | undefined,
    assertCurrent: () => void,
    assertSaveable: () => void,
    current: PackageOperation,
  ) {
    const trust = sessionTrust();
    const context = await open(agentDir, cwd, trust);
    assertCurrent();
    if (revision(context, cwd) !== request.revision)
      throw new Error("Package declarations or project trust changed. Reload the manager.");
    if (cwd && isProjectTrusted(cwd, agentDir, sessionTrust()) !== context.projectTrusted)
      throw new Error("Project trust changed. Reload the manager.");
    if (request.target.scope === "project" && !context.projectTrusted)
      throw new Error("Trust this project before changing its packages.");
    const manager = context.manager;
    manager.setProgressCallback((event) => {
      // A bare completion event only repeats the start line.
      if (event.type === "complete" && !event.message) return;
      current.progress = [
        ...current.progress,
        event.message || `${event.action}: ${event.source}`,
      ].slice(-50);
    });
    if (request.action === "update") {
      if (piOffline()) return offlineUpdateMessage;
      try {
        await manager.update();
      } catch (error) {
        throw new UpdateUncertainError(error instanceof Error ? error.message : String(error), {
          cause: error,
        });
      }
      return "Update completed. Pi skips local sources and pinned npm versions.";
    }
    const source = request.source.trim();
    if (!source) throw new Error("Enter a package source.");
    if (request.action === "install" && piOffline() && !localSource(source))
      throw new Error("Pi is offline. Use a local path or disable offline mode.");
    const options = { local: request.target.scope === "project" };
    if (request.action === "remove") {
      const scope = options.local ? "project" : "user";
      if (
        !manager
          .listConfiguredPackages()
          .some((item) => item.source === source && item.scope === scope)
      )
        throw new Error("This package is no longer configured in the selected scope.");
    }
    try {
      if (request.action === "remove") await manager.remove(source, options);
      else await manager.install(source, options);
      assertSaveable();
      const latest = await open(agentDir, cwd, trust);
      assertSaveable();
      if (revision(latest, cwd) !== request.revision)
        throw new Error("Package declarations changed before saving.");
      if (request.action === "remove") {
        const settings = options.local
          ? context.settings.getProjectSettings()
          : context.settings.getGlobalSettings();
        const remaining = (settings.packages ?? []).filter(
          (item) => (typeof item === "string" ? item : item.source) !== source,
        );
        if (options.local) context.settings.setProjectPackages(remaining);
        else context.settings.setPackages(remaining);
      } else manager.addSourceToSettings(source, options);
      await context.settings.flush();
      const errors = context.settings.drainErrors();
      if (errors.length)
        throw new Error(
          `Pi settings could not be saved: ${errors.map(({ error }) => error.message).join("; ")}`,
        );
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      // Pi checks a local path before changing any files.
      if (detail.startsWith("Path does not exist:")) throw error;
      throw new Error(`Package files may have changed. Inspect them before retrying. ${detail}`, {
        cause: error,
      });
    }
    return `Package ${request.action} finished. Reload affected conversations to apply changes.`;
  }

  return {
    inspect,
    start,
    snapshot: () => operation,
    async close() {
      closed = true;
      await pending;
    },
  };
}
