import manifest from "../../desktop/src-tauri/Cargo.toml";
import { dirname } from "node:path";
import { parseStandaloneOptions } from "./runtime/standalone-config";
import { startStandalone } from "./runtime/standalone";

const abort = new AbortController();
const stop = () => abort.abort(new Error("Standalone shutdown requested"));
process.once("SIGINT", stop);
process.once("SIGTERM", stop);

try {
  const version = (manifest as { package?: { version?: unknown } }).package?.version;
  if (typeof version !== "string" || !Bun.semver.satisfies(version, version)) {
    throw new Error("The desktop Cargo manifest must contain a valid package version.");
  }
  const executableDirectory = Bun.isStandaloneExecutable
    ? dirname(process.execPath)
    : process.cwd();
  const options = await parseStandaloneOptions(process.argv.slice(2), executableDirectory);
  const runtime = await startStandalone(options, version, abort.signal, (error) => {
    console.error(error.message);
  });
  let shutdownError: unknown;
  try {
    console.log(`Goldfinch standalone backend listening at ${runtime.endpoint}`);
    console.log(`Backend logs: ${runtime.runDirectory}`);
    console.warn(
      "WARNING: This backend has no authentication. Anyone who can reach it can access its data and run tools as the backend user. Restrict access with a firewall, VPN, or authenticated proxy.",
    );
    if (options.hostname === "0.0.0.0")
      console.log(`Connect from another machine using http://<server-ip>:${options.port}.`);
    if (!abort.signal.aborted) {
      await new Promise<void>((resolve) => abort.signal.addEventListener("abort", () => resolve()));
    }
    const state = await runtime.prepareQuit();
    if (state.sessions.length || state.pendingDeletionShutdown) {
      const count = state.sessions.length;
      const work = count
        ? `${count} active or queued session${count === 1 ? "" : "s"}`
        : "a session deletion still in progress";
      console.error(`Shutdown requested with ${work}; work may be interrupted.`);
    }
    if (state.drafts.status === "error") {
      console.error(`Cannot inspect drafts before shutdown: ${state.drafts.message}`);
      process.exitCode = 1;
    }
  } catch (error) {
    shutdownError = error;
  }
  try {
    await runtime.close();
  } catch (error) {
    if (shutdownError) {
      throw new AggregateError([shutdownError, error], "Cannot inspect and close the backend");
    }
    throw error;
  }
  if (shutdownError) throw shutdownError;
} catch (error) {
  console.error("Standalone backend startup or shutdown failed.", error);
  process.exitCode = 1;
} finally {
  process.off("SIGINT", stop);
  process.off("SIGTERM", stop);
}
