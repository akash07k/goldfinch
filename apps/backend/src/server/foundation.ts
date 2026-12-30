import { isAbsolute } from "node:path";
import { stat } from "node:fs/promises";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import {
  createConversationAnnouncements,
  validateDebugAction,
  validateDebugActionResult,
  validateConversationEvent,
  validateFoundationStateEvent,
  validateOpenConversation,
  type ComposerBusySend,
  type ComposerSendKey,
  type ClassifiedFeedback,
  type AccessibilityAction,
  type ConversationEvent,
  type DebugActionResult,
  type FoundationStateEvent,
  type NavigationPreferences,
  type QuestionPresentation,
  type ComposerEditLatestKey,
  type Settings,
} from "contracts";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { createConversation } from "../pi/conversation/conversation";
import { createQuestionJournal } from "../pi/extensions/question-journal";
import { createQuestionRequests } from "../pi/extensions/question-requests";
import { configuredSessionDirectory, createSessionManager, samePath } from "../pi/sessions/manager";
import { createChatWorkspaces } from "../pi/sessions/chat-workspace";
import { isErrorCode } from "../storage/atomic-file";
import { createSessionVisits } from "../pi/sessions/discovery/session-visits";
import { createSessionDiscovery } from "./sessions/discovery/session-discovery";
import { conversationRoutes } from "./conversation/conversation-routes";
import { createNativeSessionNames } from "./conversation/native-session-names";
import { branchRoutes } from "./sessions/actions/branch-routes";
import { claimPreparedSessionDeletion, sessionRoutes } from "./sessions/session-routes";
import { sessionRootsRoute } from "./sessions/navigation/session-roots-route";
import { navigationRoute } from "./sessions/navigation/navigation-route";
import { inspectQuitDrafts } from "./sessions/drafts/quit-drafts";
import { accessibilitySettingsRoute } from "./settings/accessibility-settings-route";
import { composerSettingsRoute } from "./settings/composer-settings-route";
import { piProfileRoute, type PiProfileControl } from "./settings/pi-profile-route";
import { createProviderSetupService } from "./providers/provider-setup-service";
import { automaticRefreshRoute } from "./providers/automatic-refresh-route";
import { providerSetupRoute } from "./providers/provider-setup-route";
import { systemPromptRoute } from "./settings/system-prompt-route";
import { providerDefaultsRoute } from "./providers/provider-defaults-route";
import { mcpConfigRoute } from "./mcp/mcp-config-route";
import { mcpSessionRoute } from "./mcp/mcp-session-route";
import { createPackageService } from "../pi/packages/package-service";
import { packageRoute } from "./packages/package-route";
import { createNotificationHistory } from "./notifications/notification-history";
import {
  createConversationNotifications,
  pendingNotifications,
} from "./notifications/conversation-notifications";
import { notificationRoutes } from "./notifications/notification-routes";
import { apiOrigin, type OriginPolicy } from "./api-origin";
import { requireJson } from "./require-json";
import { serveEvents, type Subscriber } from "./events/event-stream";
import { createConversationViews } from "./events/conversation-views";
import { withEditorOrigin } from "../pi/extensions/editor-origin";
import { CredentialSettlementError } from "../pi/conversation/lifecycle/conversation-runtime";
import type { BackendLogger } from "../diagnostics/logging";

export type ServerOperation =
  | "server-request"
  | "event-stream"
  | "state-publish"
  | "selection-load"
  | "session-discovery"
  | "session-visits"
  | "draft-save"
  | "conversation";

export function createFoundationHandler(
  getState: () => FoundationStateEvent,
  getAllowedOrigin: () => OriginPolicy,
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
  bundledSounds?: string,
  logger?: BackendLogger,
  updateAutomaticRefresh?: (enabled: boolean) => Promise<Settings>,
  canDeliverRemoteEvents?: (controller: string) => boolean,
  onSessionName?: (sessionId: string, name?: string) => void,
  profile?: PiProfileControl,
) {
  const app = new Hono();
  const feedback =
    onFeedback &&
    createConversationAnnouncements(() => {}, {
      onFeedback: (event, sessionLabel) => onFeedback({ ...event, sessionLabel }),
    });
  const publishSessionNames = onSessionName && createNativeSessionNames(onSessionName);
  const subscribers = new Set<Subscriber>();
  const notifications = createNotificationHistory(dataRoot, () => {
    for (const subscriber of subscribers)
      subscriber.enqueue({ name: "notification-change", data: "{}" });
  });
  let notificationWriteFailures = 0;
  const recordNotification = (entry: Parameters<typeof notifications.append>[0]) => {
    void notifications.append(entry).catch((error: unknown) => {
      notificationWriteFailures++;
      reportError(error instanceof Error ? error : new Error(String(error)), "server-request");
      for (const subscriber of subscribers)
        subscriber.enqueue({ name: "notification-error", data: "{}" });
    });
  };
  const packages = createPackageService(getAgentDir(), recordNotification);
  const conversationNotifications = createConversationNotifications(recordNotification);
  let pendingNotificationSignature = "[]";
  let closed = false;
  let preparing: Promise<void> | undefined;
  let preparingController: string | undefined;
  const visits = createSessionVisits(dataRoot);
  const chats = createChatWorkspaces(dataRoot);
  const discovery = createSessionDiscovery(
    () => getState().settings,
    async () => conversation.retainedCwds(),
    () => conversation.retainedConflicts(),
    (error) => reportError(error, "session-discovery"),
    (data) => {
      for (const subscriber of subscribers) {
        if (subscriber.discovery) subscriber.enqueue({ name: "session-discovery", data });
      }
    },
    (cwd) => chats.isChat(cwd),
  );
  const conversation = createConversation(
    publishConversation,
    (error) => reportError(error, "conversation"),
    logger,
    () => getState().settings.providers?.automaticCatalogRefresh ?? true,
    createQuestionRequests(
      createQuestionJournal(dataRoot),
      (error) => reportError(error, "conversation"),
      () => {
        for (const subscriber of subscribers)
          subscriber.enqueue({ name: "question-recovery-change", data: "{}" });
      },
    ),
    () => getState().settings.reading?.transcriptLoadSize ?? 50,
    chats,
  );
  const views = createConversationViews(conversation, subscribers, canDeliverRemoteEvents);
  const providerSetup = createProviderSetupService(dataRoot, conversation.refreshProviderModels, {
    settings: () => getState().settings.feedback,
    publish: onFeedback,
    record: (event) =>
      recordNotification({
        source: "backend",
        kind: event.kind === "error" ? "error" : "completion",
        message: event.message,
      }),
    recordLlama: (state) => {
      if (state.message)
        recordNotification({
          source: "backend",
          kind: state.status === "complete" ? "completion" : "error",
          message: state.message,
        });
    },
    report: (error) => reportError(error, "conversation"),
  });

  const snapshot = () => JSON.stringify(validateFoundationStateEvent(getState()));

  function publishConversation(event: ConversationEvent) {
    if (closed) throw new Error("Cannot publish after the server is closed");
    const data = JSON.stringify(validateConversationEvent(event));
    conversationNotifications.receive(event);
    if (event.type === "conversation-state") {
      publishSessionNames?.(event);
      const signature = JSON.stringify(pendingNotifications(event));
      if (signature !== pendingNotificationSignature) {
        pendingNotificationSignature = signature;
        for (const subscriber of subscribers)
          subscriber.enqueue({ name: "notification-pending-change", data: "{}" });
      }
    }
    if (feedback) {
      try {
        feedback.setFeedback(getState().settings.feedback);
        feedback.receive(event);
      } catch (error) {
        reportError(error instanceof Error ? error : new Error(String(error)), "conversation");
      }
    }
    for (const subscriber of subscribers) {
      const projected = views.project(subscriber, event);
      if (!projected) continue;
      const payload =
        projected === event ? data : JSON.stringify(validateConversationEvent(projected));
      subscriber.enqueue({ name: projected.type, data: payload });
    }
  }

  async function recordVisit(cwd: string, sessionFile: string, replacedFile?: string) {
    try {
      await visits.record({ cwd, sessionFile }, replacedFile);
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      reportError(failure, "session-visits");
      throw new Error(
        `The session is open, but its recent history could not be saved: ${failure.message}`,
        {
          cause: error,
        },
      );
    }
  }

  app.use("/api/conversation/*", async (context, next) => {
    if (closed) {
      return context.json(
        { error: { code: "shutting-down", message: "Server is shutting down" } },
        503,
      );
    }
    await next();
  });

  for (const group of ["conversation", "settings", "providers", "notifications"])
    app.use(`/api/${group}/*`, requireJson);

  app.onError((error, context) => {
    reportError(error, "server-request");
    return context.json(
      { error: { code: "internal-error", message: "Internal server error" } },
      500,
    );
  });

  app.get("/api/events", (context) => {
    if (closed) {
      return context.json(
        { error: { code: "shutting-down", message: "Server is shutting down" } },
        503,
      );
    }
    const controller = context.req.query("controller");
    const resume = context.req.query("session");
    if (controller && !views.has(controller)) {
      const selected =
        resume &&
        (conversation.hasRetained(resume) || conversation.snapshot().session?.sessionId === resume)
          ? resume
          : null;
      views.select(controller, selected);
    }
    return streamSSE(context, async (stream) => {
      await serveEvents(
        stream,
        subscribers,
        context.req.query("discovery") === "1",
        (subscriber) => {
          subscriber.enqueue({ name: "foundation-state", data: snapshot() });
          const state = views.snapshot(subscriber);
          subscriber.enqueue({
            name: state.type,
            data: JSON.stringify(validateConversationEvent(state)),
          });
          if (subscriber.discovery) {
            const current = discovery.start();
            if (current) subscriber.enqueue({ name: "session-discovery", data: current });
          }
        },
        (error) => reportError(error, "event-stream"),
        Boolean(controller) || typeof getAllowedOrigin() !== "string",
        () => !controller || !canDeliverRemoteEvents || canDeliverRemoteEvents(controller),
        controller,
      );
    });
  });

  function publishState() {
    // In-flight settings updates can finish after subscribers have been closed.
    if (closed) return;
    const event = { name: "foundation-state", data: snapshot() };
    for (const subscriber of subscribers) subscriber.enqueue(event);
  }

  app.post("/api/settings/debug", async (context) => {
    let debug: boolean;
    let fullPayload: boolean;
    try {
      const action = validateDebugAction(await context.req.json());
      debug = action.debug;
      fullPayload = action.fullPayload ?? false;
      if (fullPayload && !debug) throw new Error("Full payload requires debug logging.");
    } catch {
      return context.json(
        { error: { code: "invalid-request", message: "Invalid debug preference" } },
        400,
      );
    }
    let result: DebugActionResult;
    try {
      result = await updateDebug(debug, fullPayload);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Cannot save settings";
      return context.json({ error: { code: "settings-save-failed", message } }, 500);
    }
    result = validateDebugActionResult(result);
    try {
      publishState();
    } catch (error) {
      reportError(error instanceof Error ? error : new Error(String(error)), "state-publish");
    }
    return context.json(result);
  });

  app.route(
    "/api/settings",
    composerSettingsRoute(updateComposer, publishState, (error) =>
      reportError(error, "state-publish"),
    ),
  );
  if (profile)
    app.route(
      "/api/settings/pi-profile",
      piProfileRoute(profile, publishState, (error) => reportError(error, "state-publish")),
    );
  app.route("/api/providers", providerSetupRoute(providerSetup, conversation.assertAdmission));
  app.route("/api/settings", systemPromptRoute(conversation, undefined, views.get));
  app.route("/api/settings", providerDefaultsRoute(providerSetup, conversation, views.get));
  app.route(
    "/api/settings",
    mcpConfigRoute(conversation, undefined, views.get, recordNotification),
  );
  app.route("/api/settings", mcpSessionRoute(conversation, views.get, recordNotification));
  app.route("/api/settings", packageRoute(packages, conversation, views.get));
  app.route(
    "/api/notifications",
    notificationRoutes(
      notifications,
      (error) => reportError(error, "server-request"),
      () => pendingNotifications(conversation.snapshot()),
      () => notificationWriteFailures,
    ),
  );
  app.route(
    "/api/settings",
    automaticRefreshRoute(
      updateAutomaticRefresh,
      conversation.cancelAutomaticRefresh,
      publishState,
      (error) => reportError(error, "state-publish"),
    ),
  );

  app.route(
    "/api/settings",
    sessionRootsRoute(
      updateRoots,
      publishState,
      (error) => reportError(error, "state-publish"),
      () => {
        void discovery.refresh();
      },
    ),
  );
  app.route(
    "/api/settings",
    accessibilitySettingsRoute(
      dataRoot,
      updateAccessibility,
      publishState,
      (error) => reportError(error, "state-publish"),
      bundledSounds,
    ),
  );
  app.route(
    "/api/settings",
    navigationRoute(
      () => getState().settings,
      updateNavigation,
      publishState,
      (error) => reportError(error, "state-publish"),
    ),
  );

  async function completeDeleted(token: string) {
    const { sessionFile, cwd } = conversation.deletionTarget(token);
    conversation.beginDeletionCleanup(token);
    try {
      if (!cwd) throw new Error("The deleted session has no working directory.");
      conversation.forgetDeleted(token);
      await visits.remove(sessionFile);
      const navigation = getState().settings.navigation;
      if (navigation?.pinnedSessions.some((entry) => samePath(entry.sessionFile, sessionFile))) {
        await updateNavigation({
          ...navigation,
          pinnedSessions: navigation.pinnedSessions.filter(
            (entry) => !samePath(entry.sessionFile, sessionFile),
          ),
        });
        publishState();
      }
      void discovery.refresh();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const failure = new Error(`Session deletion cleanup failed: ${message}`, {
        cause: error,
      });
      conversation.deletionCleanupFailed(token, failure.message);
      throw failure;
    }
  }

  async function prepareDraftQuit() {
    await conversation.waitForDeletionCleanup();
    const token = conversation.pendingDeletionCleanup();
    if (token) {
      await completeDeleted(token);
      conversation.finishDeletion(token);
    }
    return inspectQuitDrafts(conversation);
  }

  const sessionRouter = sessionRoutes(
    conversation,
    (error) => reportError(error, "selection-load"),
    () => Boolean(preparing),
    visits,
    completeDeleted,
    views.get,
  );
  app.route("/api/conversation", sessionRouter);
  app.route(
    "/api/conversation",
    conversationRoutes(
      conversation,
      (error, kind) => reportError(error, kind ?? "server-request"),
      (owner) =>
        owner === null
          ? [...subscribers].some((subscriber) => !subscriber.controller)
          : Boolean(canDeliverRemoteEvents?.(owner)),
    ),
  );

  app.route(
    "/api/conversation",
    branchRoutes(
      conversation,
      () => discovery.refresh(),
      (error) => reportError(error, "server-request"),
      async (sessionId, destinationId, controller) => {
        if (preparing) throw new Error("Wait for the session switch to finish.");
        if (sessionId === destinationId || views.get(controller) !== destinationId)
          throw new Error("The new session is no longer selected.");
        if (conversation.snapshot(destinationId).session?.status !== "ready")
          throw new Error("The new session is no longer ready.");
        if (views.hasOther(sessionId, controller)) return "shared";
        await conversation.releaseFreshSource(sessionId, destinationId);
        return "released";
      },
    ),
  );

  app.post("/api/conversation/open", async (context) => {
    let selection: ReturnType<typeof validateOpenConversation>;
    try {
      selection = validateOpenConversation(await context.req.json());
    } catch {
      return context.json(
        { error: { code: "invalid-request", message: "Invalid conversation selection" } },
        400,
      );
    }
    const chat = "chat" in selection;
    const cwd = "cwd" in selection ? selection.cwd : undefined;
    const requestedFile = "cwd" in selection ? selection.sessionFile : undefined;
    const name = "cwd" in selection ? selection.name : undefined;
    if (name && requestedFile)
      return context.json(
        { error: { code: "invalid-request", message: "Cannot name a saved session" } },
        400,
      );
    if ((!chat && (!cwd || !isAbsolute(cwd))) || (requestedFile && !isAbsolute(requestedFile))) {
      return context.json(
        { error: { code: "invalid-request", message: "Conversation paths must be absolute" } },
        400,
      );
    }
    const controller = context.req.header("x-goldfinch-controller");
    while (preparing) {
      if (preparingController === controller)
        return context.json(
          { error: { code: "conversation-open", message: "A conversation is already opening" } },
          409,
        );
      await preparing;
      if (controller && canDeliverRemoteEvents && !canDeliverRemoteEvents(controller))
        return context.json(
          {
            error: {
              code: "controller-expired",
              message: "The backend connection is no longer active.",
            },
          },
          409,
        );
      if (closed)
        return context.json(
          { error: { code: "shutting-down", message: "Server is shutting down" } },
          503,
        );
    }
    let finishPreparation: () => void = () => {};
    preparing = new Promise<void>((resolve) => {
      finishPreparation = resolve;
    });
    preparingController = controller;
    const reportOpenFailure = (error: unknown) =>
      reportError(error instanceof Error ? error : new Error(String(error)), "conversation");
    try {
      const sdk = await import("@earendil-works/pi-coding-agent");
      if (closed) {
        return context.json(
          { error: { code: "shutting-down", message: "Server is shutting down" } },
          503,
        );
      }
      try {
        conversation.assertAdmission();
      } catch (error) {
        const message = error instanceof Error ? error.message : "Cannot open the conversation";
        return context.json({ error: { code: "conversation-admission-closed", message } }, 409);
      }
      const workingDirectory =
        chat || (!requestedFile && cwd && chats.isChat(cwd)) ? await chats.create() : cwd!;
      if (requestedFile && chats.isChat(workingDirectory)) {
        try {
          if (!(await stat(workingDirectory)).isDirectory())
            throw new Error("The chat workspace is not a directory.");
        } catch (error) {
          if (isErrorCode(error, "ENOENT"))
            throw new Error("The chat workspace is missing; its files have not been restored.");
          throw error;
        }
      }
      const retained = requestedFile
        ? conversation.retainedManager(workingDirectory, requestedFile)
        : undefined;
      const manager =
        retained ??
        createSessionManager(
          sdk,
          workingDirectory,
          requestedFile,
          configuredSessionDirectory(workingDirectory),
        );
      conversation.assertCanOpen(manager);
      if (name) manager.appendSessionInfo(name);
      withEditorOrigin(controller ?? null, (finishOrigin) => {
        try {
          void conversation.open(manager).then(finishOrigin, (error: unknown) => {
            finishOrigin();
            reportOpenFailure(error);
          });
        } catch (error) {
          finishOrigin();
          throw error;
        }
      });
      const selectionId = "selectionId" in selection ? selection.selectionId : undefined;
      views.select(controller, manager.getSessionId(), selectionId);
      void discovery.refresh();
      await recordVisit(manager.getCwd(), manager.getSessionFile()!);
      return context.json({ sessionId: manager.getSessionId() }, 202);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Cannot open the conversation";
      return context.json({ error: { code: "conversation-open-failed", message } }, 422);
    } finally {
      preparing = undefined;
      preparingController = undefined;
      finishPreparation();
    }
  });

  const localApp = new Hono();
  localApp.use("/api/*", apiOrigin(getAllowedOrigin));
  localApp.route("/", app);
  return {
    app: localApp,
    remoteBackend: app,
    conversation,
    forgetRemoteView(id: string) {
      views.forget(id);
      for (const subscriber of subscribers) {
        if (subscriber.controller === id) subscriber.stop();
      }
    },
    isPreparing: () => Boolean(preparing),
    claimDeletion: (update: {
      cwd: string;
      sessionFile: string;
      sessionId: string;
      token: string;
    }) => claimPreparedSessionDeletion(conversation, () => Boolean(preparing), update),
    prepareDraftQuit,
    completeDeleted,
    async notifyRemoteShutdown() {
      const active = [...subscribers].filter((subscriber) => subscriber.controller);
      if (!active.length) return;
      const notice = { name: "backend-shutdown", data: '{"type":"backend-shutdown"}' };
      for (const subscriber of active) subscriber.finishWith(notice);
      await Promise.race([
        Promise.all(active.map((subscriber) => subscriber.finished)),
        new Promise((resolve) => setTimeout(resolve, 500)),
      ]);
    },
    async close() {
      closed = true;
      if (preparing) await preparing;
      const active = [...subscribers];
      for (const subscriber of active) subscriber.stop();
      const providerClose = await Promise.allSettled([providerSetup.close(), packages.close()]);
      const shutdown = await Promise.allSettled([
        conversation.close(),
        discovery.close(),
        ...active.map((subscriber) => subscriber.finished),
      ]);
      await notifications.drain();
      const errors = [...providerClose, ...shutdown].flatMap((result) =>
        result.status === "rejected" ? [result.reason] : [],
      );
      if (errors.length === 1) throw errors[0];
      if (errors.some((error) => error instanceof CredentialSettlementError))
        throw new CredentialSettlementError(errors);
      if (errors.length) throw new AggregateError(errors, "Cannot close application services");
    },
  };
}
