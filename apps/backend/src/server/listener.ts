import type {
  AccessibilityAction,
  ComposerBusySend,
  ComposerSendKey,
  ClassifiedFeedback,
  DebugActionResult,
  FoundationStateEvent,
  LocalNetworkSettings,
  NavigationPreferences,
  QuestionPresentation,
  ComposerEditLatestKey,
  Settings,
} from "contracts";
import { defaultLocalNetworkSettings } from "contracts";
import { stat } from "node:fs/promises";
import { networkInterfaces } from "node:os";
import { isAbsolute, join } from "node:path";
import { serveStatic } from "@hono/bun";
import { Hono } from "hono";
import { compress } from "hono/compress";
import { createFoundationHandler, type ServerOperation } from "./foundation";
import { createRemoteApi } from "./connection/remote-api";
import { createController } from "./connection/controller";
import { createUploads } from "./connection/uploads";
import { createLocalNetwork } from "./connection/local-network";
import { localNetworkRoute } from "./connection/local-network-route";
import { apiOrigin } from "./api-origin";
import { requireJson } from "./require-json";
import { beginSessionDeletion } from "./sessions/session-routes";
import { backendUpdates } from "./backend-updates";
import type { BackendLogger } from "../diagnostics/logging";
import type { PiProfileControl } from "./settings/pi-profile-route";

export type RemoteListenerOptions = {
  hostname: string;
  port: number;
  frontend: string;
  browserOrigins?: readonly string[];
};

type LocalNetworkOptions = {
  frontendDirectory?: string;
  save: (value: LocalNetworkSettings) => Promise<void>;
  onChange?: (status: { active: boolean; error?: string }) => void;
};

async function frontendApplication(path: string) {
  if (!isAbsolute(path)) throw new Error("The frontend bundle path must be absolute.");
  try {
    if (!(await stat(join(path, "index.html"))).isFile())
      throw new Error("The frontend index is not a file.");
  } catch (cause) {
    throw new Error("Cannot read the configured frontend bundle.", { cause });
  }
  const app = new Hono();
  app.use(
    "*",
    compress({
      encoding: "gzip",
      contentTypeFilter: /^text\/(?:javascript|css)(?:;|$)/i,
    }),
  );
  app.use("*", serveStatic({ root: path }));
  return app;
}

export async function startFoundationListener(
  soundsDirectory: string,
  getState: () => FoundationStateEvent,
  reportError: (error: Error, operation: ServerOperation) => void,
  updateDebug: (debug: boolean, fullPayload: boolean) => Promise<DebugActionResult>,
  dataRoot: string,
  updateComposer: (
    sendKey: ComposerSendKey,
    busySend?: ComposerBusySend,
    questionPresentation?: QuestionPresentation,
    editLatestKey?: ComposerEditLatestKey,
    questionContextExpanded?: boolean,
  ) => Promise<Settings>,
  updateRoots: (roots: string[]) => Promise<Settings>,
  updateNavigation: (navigation: NavigationPreferences) => Promise<Settings>,
  updateAccessibility: (action: AccessibilityAction) => Promise<Settings>,
  onFeedback?: (event: ClassifiedFeedback) => void,
  logger?: BackendLogger,
  updateAutomaticRefresh?: (enabled: boolean) => Promise<Settings>,
  remote?: RemoteListenerOptions,
  localNetworkOptions?: LocalNetworkOptions,
  onSessionName?: (sessionId: string, name?: string) => void,
  profile?: PiProfileControl,
) {
  const frontend = remote ? await frontendApplication(remote.frontend) : undefined;
  const controller = createController((id) => handler.forgetRemoteView(id));
  let uploads = remote ? createUploads(dataRoot) : undefined;
  await uploads?.initialize();
  const handler = createFoundationHandler(
    () => ({ ...getState(), pathStyle: process.platform === "win32" ? "windows" : "posix" }),
    () =>
      remote
        ? { remote: true, browserOrigins: remote.browserOrigins }
        : `http://127.0.0.1:${server.port}`,
    reportError,
    updateDebug,
    dataRoot,
    updateComposer,
    updateRoots,
    updateNavigation,
    updateAccessibility,
    onFeedback,
    soundsDirectory,
    logger,
    updateAutomaticRefresh,
    (id) => controller.owns(id, performance.now()),
    onSessionName,
    profile,
  );
  const updates = backendUpdates(getState().appVersion, !!remote);
  handler.remoteBackend.route("/api/backend-updates", updates);
  handler.app.route("/api/backend-updates", updates);
  // Bun stops counting a request when its client disconnects, even if its handler is still running.
  const requests = new Map<Promise<Response>, boolean>();
  let stopping = false;
  let preparingQuit = false;
  let changingNetwork = false;
  let networkChange: Promise<void> | undefined;
  let network: ReturnType<typeof Bun.serve> | undefined;
  const localNetwork =
    localNetworkOptions && !remote
      ? createLocalNetwork({
          settings: () => getState().settings.localNetwork ?? defaultLocalNetworkSettings,
          save: localNetworkOptions.save,
          enable: async (port) => {
            if (!localNetworkOptions.frontendDirectory)
              throw new Error("The packaged browser frontend is unavailable.");
            await enableNetwork({
              hostname: "0.0.0.0",
              port,
              frontend: localNetworkOptions.frontendDirectory,
            });
          },
          disable: disableNetwork,
          addresses: (port) => [
            ...new Set(
              Object.values(networkInterfaces())
                .flatMap((entries) => entries ?? [])
                .filter((entry) => entry.family === "IPv4" && !entry.internal)
                .map((entry) => `http://${entry.address}:${port}`),
            ),
          ],
          connected: () => controller.count(performance.now()),
          onChange: localNetworkOptions.onChange,
        })
      : undefined;
  const localApp = new Hono();
  if (localNetwork) {
    localApp.use(
      "/api/local-network",
      apiOrigin(() => endpoint),
      requireJson,
    );
    localApp.route("/api/local-network", localNetworkRoute(localNetwork));
  }
  localApp.route("/", handler.app);
  const api = remote
    ? createRemoteApi(
        handler.remoteBackend,
        controller,
        remote.browserOrigins,
        uploads,
        (error) => reportError(error, "server-request"),
        () => !stopping && !preparingQuit,
      )
    : localApp;
  async function dispatch(
    request: Request,
    instance: { timeout: (request: Request, seconds: number) => void },
    assets: Hono | undefined,
    target: Hono,
  ) {
    const path = new URL(request.url).pathname;
    const deletion = request.method === "POST" && path === "/api/conversation/deletion";
    if (deletion && stopping) {
      return Response.json(
        { error: { code: "shutting-down", message: "Server is shutting down" } },
        { status: 503 },
      );
    }
    if (path === "/api/events" || path === "/api/uploads") instance.timeout(request, 0);
    const browserFile =
      assets &&
      (request.method === "GET" || request.method === "HEAD") &&
      path !== "/api" &&
      !path.startsWith("/api/");
    const response = Promise.resolve(
      assets && browserFile ? assets.fetch(request) : target.fetch(request),
    );
    requests.set(response, deletion);
    try {
      return await response;
    } finally {
      requests.delete(response);
    }
  }
  const server = Bun.serve({
    hostname: remote?.hostname ?? "127.0.0.1",
    port: remote?.port ?? 0,
    ...(remote ? { maxRequestBodySize: Number.MAX_SAFE_INTEGER } : {}),
    fetch: (request, instance) => dispatch(request, instance, frontend, api),
  });
  const hostname = remote?.hostname ?? "127.0.0.1";
  const urlHost = hostname.includes(":") && !hostname.startsWith("[") ? `[${hostname}]` : hostname;
  const endpoint = `http://${urlHost}:${server.port}`;
  function beginNetworkChange() {
    if (changingNetwork) throw new Error("Network access is already changing.");
    changingNetwork = true;
    let finishChange = () => {};
    networkChange = new Promise<void>((resolve) => {
      finishChange = resolve;
    });
    return () => {
      changingNetwork = false;
      finishChange();
      networkChange = undefined;
    };
  }
  async function disableNetwork(graceful = false) {
    const finishChange = beginNetworkChange();
    const active = network;
    try {
      if (active) {
        controller.revokeAll();
        if (graceful) {
          const stopped = active.stop();
          await Promise.race([stopped, Bun.sleep(500)]);
        }
        await active.stop(true);
        network = undefined;
      }
    } finally {
      finishChange();
    }
  }
  async function enableNetwork(options: RemoteListenerOptions) {
    if (remote || network) throw new Error("Network access is already enabled.");
    if (stopping || changingNetwork) throw new Error("Network access is unavailable.");
    const finishChange = beginNetworkChange();
    try {
      const assets = await frontendApplication(options.frontend);
      if (!uploads) {
        const storage = createUploads(dataRoot);
        await storage.initialize();
        uploads = storage;
      }
      if (stopping) throw new Error("The backend is shutting down.");
      const remoteApi = createRemoteApi(
        handler.remoteBackend,
        controller,
        options.browserOrigins,
        uploads,
        (error) => reportError(error, "server-request"),
        () => !stopping && !preparingQuit,
      );
      network = Bun.serve({
        hostname: options.hostname,
        port: options.port,
        maxRequestBodySize: Number.MAX_SAFE_INTEGER,
        fetch: (request, instance) => dispatch(request, instance, assets, remoteApi),
      });
      const host =
        options.hostname.includes(":") && !options.hostname.startsWith("[")
          ? `[${options.hostname}]`
          : options.hostname;
      return `http://${host}:${network.port}`;
    } finally {
      finishChange();
    }
  }
  if (localNetwork) {
    try {
      await localNetwork.restore();
    } catch (error) {
      reportError(error instanceof Error ? error : new Error(String(error)), "server-request");
    }
  }
  return {
    endpoint,
    connectedFrontends: () => controller.count(performance.now()),
    enableNetwork,
    disableNetwork,
    beginDeletion: (request: {
      cwd: string;
      sessionFile: string;
      sessionId: string;
      token?: string;
    }) =>
      request.token
        ? handler.claimDeletion({ ...request, token: request.token })
        : beginSessionDeletion(handler.conversation, handler.isPreparing(), request),
    async finishDeletion(this: void, token: string, deleted: boolean) {
      if (deleted) await handler.completeDeleted(token);
      if (!deleted && handler.conversation.isDeletionCleanup(token)) return;
      handler.conversation.finishDeletion(token);
    },
    prepareQuit: async () => {
      const sessions = handler.conversation.prepareQuit();
      preparingQuit = true;
      const pendingDeletionShutdown = handler.conversation.hasPendingDeletionShutdown();
      const connectedFrontends = controller.count(performance.now());
      try {
        await handler.prepareDraftQuit();
        return {
          sessions,
          ...(connectedFrontends ? { connectedFrontends } : {}),
          ...(pendingDeletionShutdown ? { pendingDeletionShutdown: true } : {}),
          drafts: { status: "ready" as const },
        };
      } catch (error) {
        return {
          sessions,
          ...(connectedFrontends ? { connectedFrontends } : {}),
          ...(pendingDeletionShutdown ? { pendingDeletionShutdown: true } : {}),
          drafts: {
            status: "error" as const,
            message:
              error instanceof Error && error.message ? error.message : "Cannot inspect drafts.",
          },
        };
      }
    },
    cancelQuit(this: void) {
      handler.conversation.cancelQuit();
      preparingQuit = false;
    },
    async close() {
      stopping = true;
      try {
        await networkChange;
        await handler.notifyRemoteShutdown();
        await disableNetwork(true);
        const results = await Promise.allSettled(
          [...requests].filter(([, deletion]) => deletion).map(([request]) => request),
        );
        const errors = results.flatMap((result) =>
          result.status === "rejected" ? [result.reason] : [],
        );
        try {
          await handler.close();
        } catch (error) {
          errors.push(error);
        }
        if (errors.length) throw new AggregateError(errors, "Cannot close the session listener");
      } finally {
        const stopped = server.stop();
        const deadline = performance.now() + 500;
        while ((requests.size > 0 || server.pendingRequests > 0) && performance.now() < deadline)
          await Bun.sleep(20);
        // Closes unfinished uploads and connections that have not sent a request.
        await server.stop(true);
        await stopped;
        while (requests.size > 0) await Bun.sleep(20);
      }
    },
  };
}
