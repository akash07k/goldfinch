import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  getPackageDir,
  getAgentDir,
  parseSessionEntries,
  type AgentSession,
} from "@earendil-works/pi-coding-agent";
import {
  validateCommandArguments,
  type CommandArgumentsRequest,
  type ExportSessionRequest,
  type SessionCommands,
  type SessionPathsRequest,
} from "contracts";
import {
  beginPreflight,
  hasPendingRequests,
  trackRuntimeOperation,
  type ConversationRuntime,
} from "../lifecycle/conversation-runtime";
import { suggestPaths } from "./conversation-paths";
import { assertRetainedHistory } from "../../sessions/manager";
import { resourceDiagnostic } from "../../sessions/resource-diagnostic";
import { exportBranch, exportPath } from "../transfer/conversation-export";
import { prepareSessionImport } from "../transfer/conversation-import";
import { cacheRebilling, usageBreakdown } from "../../sessions/session-statistics";
import { runMcpSessionAction, type McpSessionAction } from "../../mcp/mcp-session";
import { projectTrustPath } from "../../project-trust";
import { ProjectTrustStore } from "../../project-trust-store";

// Pi's interactive built-ins are not exposed by the SDK command registry.
const interactiveCommands = new Set([
  "settings",
  "model",
  "tree",
  "thinking",
  "scoped-models",
  "export",
  "import",
  "share",
  "bug",
  "copy",
  "name",
  "rename",
  "session",
  "changelog",
  "hotkeys",
  "fork",
  "clone",
  "clear",
  "delete",
  "hand-off",
  "trust",
  "login",
  "logout",
  "new",
  "compact",
  "resume",
  "reload",
  "quit",
  "debug",
  "arminsayshi",
  "dementedelves",
]);

export class EffectivePromptUnavailableError extends Error {
  constructor() {
    super("The selected conversation is unavailable.");
  }
}

export class SessionSelectionUnavailableError extends Error {}

export function sessionCommands(session: AgentSession, sessionId: string): SessionCommands {
  const commands: SessionCommands["commands"] = [
    { name: "tree", source: "builtin", description: "Browse session history" },
    { name: "model", source: "builtin", description: "Choose the session model" },
    { name: "scoped-models", source: "builtin", description: "Configure the model scope" },
    { name: "thinking", source: "builtin", description: "Choose the thinking level" },
    { name: "settings", source: "builtin", description: "Open Settings" },
    { name: "hotkeys", source: "builtin", description: "Open keyboard shortcuts" },
    { name: "login", source: "builtin", description: "Open provider setup" },
    { name: "logout", source: "builtin", description: "Open provider setup" },
    { name: "debug", source: "builtin", description: "Open logging settings" },
    { name: "new", source: "builtin", description: "Start a new session" },
    { name: "resume", source: "builtin", description: "Find a saved session" },
    { name: "name", source: "builtin", description: "Rename the current session" },
    { name: "rename", source: "builtin", description: "Rename the current session" },
    { name: "quit", source: "builtin", description: "Quit Goldfinch" },
    { name: "copy", source: "builtin", description: "Copy the last assistant response" },
    { name: "session", source: "builtin", description: "View session statistics" },
    { name: "compact", source: "builtin", description: "Compact the conversation" },
    { name: "reload", source: "builtin", description: "Reload Pi resources and extensions" },
    { name: "changelog", source: "builtin", description: "View Pi release notes" },
    { name: "trust", source: "builtin", description: "View or change project trust" },
    { name: "export", source: "builtin", description: "Export the current branch" },
    { name: "import", source: "builtin", description: "Import a Pi JSONL session" },
    { name: "fork", source: "builtin", description: "Fork from a user message" },
    { name: "clone", source: "builtin", description: "Clone the current session" },
    { name: "clear", source: "builtin", description: "Start a fresh session" },
    { name: "delete", source: "builtin", description: "Delete the current session" },
    { name: "hand-off", source: "builtin", description: "Hand off the conversation" },
  ];
  const seen = new Set(interactiveCommands);
  for (const command of session.extensionRunner.getRegisteredCommands()) {
    if (seen.has(command.invocationName)) continue;
    seen.add(command.invocationName);
    commands.push({
      name: command.invocationName,
      source: "extension",
      ...(command.description ? { description: command.description } : {}),
    });
  }
  if (session.settingsManager.getEnableSkillCommands()) {
    for (const skill of session.resourceLoader.getSkills().skills) {
      const name = `skill:${skill.name}`;
      if (seen.has(name)) continue;
      seen.add(name);
      commands.push({ name, source: "skill", description: skill.description });
    }
  }
  for (const prompt of session.promptTemplates) {
    if (seen.has(prompt.name)) continue;
    seen.add(prompt.name);
    commands.push({ name: prompt.name, source: "prompt", description: prompt.description });
  }
  return { sessionId, commands };
}

export function createCommandServices(
  retained: Map<string, ConversationRuntime>,
  assertAdmission: () => void,
  publish: () => void,
  hasPendingRecall: (sessionId: string) => boolean,
  assertExportTarget: (path: string) => void,
  assertImportTarget: (id: string, cwd: string, sessionFile: string) => void,
) {
  function selected(sessionId: string) {
    assertAdmission();
    const record = retained.get(sessionId);
    if (
      record?.status !== "ready" ||
      !record.session ||
      record.release ||
      record.manager.getSessionId() !== sessionId
    )
      throw new SessionSelectionUnavailableError(
        "The conversation is no longer selected or ready.",
      );
    if (record.reloading)
      throw new SessionSelectionUnavailableError("Wait for the session reload to finish.");
    return { record, session: record.session };
  }

  return {
    commands(sessionId: string) {
      return sessionCommands(selected(sessionId).session, sessionId);
    },
    assistantText(sessionId: string) {
      const text = selected(sessionId).session.getLastAssistantText();
      if (!text) throw new Error("No assistant response text to copy.");
      return { sessionId, text };
    },
    effectiveSystemPrompt(sessionId: string) {
      let session: AgentSession;
      try {
        session = selected(sessionId).session;
      } catch {
        throw new EffectivePromptUnavailableError();
      }
      return { sessionId, text: session.systemPrompt, readAt: Date.now() };
    },
    sessionStats(sessionId: string) {
      const { session } = selected(sessionId);
      const { contextUsage: _contextUsage, ...stats } = session.getSessionStats();
      const entries = session.sessionManager.getEntries();
      const warming = session.cacheWarmingStatus;
      const decision = warming?.decision;
      return {
        ...stats,
        usageBreakdown: usageBreakdown(entries),
        cacheRebilling: cacheRebilling(
          entries,
          (provider, model) => session.modelRuntime.getModel(provider, model)?.cost.cacheRead,
        ),
        cacheWarming: {
          mode: session.settingsManager.getCacheWarmingMode(),
          state: warming?.state ?? "unavailable",
          ...(warming?.reason !== undefined && { reason: warming.reason }),
          ...(warming?.nextWarmAt !== undefined && { nextWarmAt: warming.nextWarmAt }),
          ...(warming?.extensionOverride && { extensionOverride: true }),
          ...(decision && { action: decision.action }),
          ...(decision?.economicsAvailable && {
            missCost: decision.missCost,
            warmCost: decision.warmCost,
          }),
        },
      };
    },
    async changelog(sessionId: string) {
      const { record, session } = selected(sessionId);
      const text = await trackRuntimeOperation(
        record,
        readFile(join(getPackageDir(), "CHANGELOG.md"), "utf8"),
      );
      if (selected(sessionId).record !== record || record.session !== session)
        throw new Error("The conversation changed while loading release notes.");
      if (!text.trim()) throw new Error("Pi release notes are empty.");
      return { sessionId, text };
    },
    trust(sessionId: string) {
      const { record, session } = selected(sessionId);
      const cwd = record.manager.getCwd();
      const entry = new ProjectTrustStore(getAgentDir()).getEntry(projectTrustPath(cwd));
      return {
        sessionId,
        cwd,
        activeTrusted: session.settingsManager.isProjectTrusted(),
        saved: entry ? { path: entry.path, trusted: entry.decision } : null,
      };
    },
    mcpSessionTrust(sessionId: string) {
      const { record, session } = selected(sessionId);
      return {
        decision: record.sessionProjectTrust,
        assertCurrent() {
          const current = selected(sessionId);
          if (current.record !== record || current.session !== session)
            throw new SessionSelectionUnavailableError("The selected conversation changed.");
        },
      };
    },
    mcpAction(sessionId: string, action: McpSessionAction, server?: string) {
      return runMcpSessionAction(selected(sessionId).record, action, server, publish);
    },
    saveTrust(sessionId: string, trusted: boolean) {
      const { record } = selected(sessionId);
      new ProjectTrustStore(getAgentDir()).set(projectTrustPath(record.manager.getCwd()), trusted);
    },
    async reload(sessionId: string) {
      const { record, session } = selected(sessionId);
      if (
        record.stopping ||
        record.navigating ||
        record.preflighting ||
        record.compacting ||
        record.compactionFlush ||
        session.isCompacting ||
        !session.isIdle ||
        record.submissions.size ||
        record.operations.size ||
        record.modelChanges.size
      )
        throw new Error("Wait for the current conversation activity to finish before reloading.");
      const finishPreflight = beginPreflight(record);
      const diagnosticStart = record.diagnostics.length;
      const pending = Promise.resolve().then(async () => {
        record.extensionText.reset();
        await session.reload({ beforeSessionStart: () => record.extensionText.reset() });
        const extensions = session.resourceLoader.getExtensions();
        const issues = [
          ...extensions.errors.map(({ path, error }) => ({
            type: "error" as const,
            message: `Cannot load extension "${path}": ${error}`,
          })),
          ...(extensions.warnings ?? []).map(({ path, warning }) => ({
            type: "warning" as const,
            message: `Extension "${path}": ${warning}`,
          })),
          ...[
            ...session.resourceLoader.getSkills().diagnostics,
            ...session.resourceLoader.getPrompts().diagnostics,
            ...session.resourceLoader.getThemes().diagnostics,
          ].map(resourceDiagnostic),
          ...session.settingsManager.drainErrors().map(({ scope, path, error }) => ({
            type: "error" as const,
            message: `Cannot load ${scope} Pi settings${path ? ` (${path})` : ""}: ${error.message}`,
          })),
        ];
        const reported = record.diagnostics.slice(diagnosticStart);
        const previous = new Set(record.reloadDiagnostics);
        record.diagnostics = record.diagnostics.filter((entry) => !previous.has(entry));
        record.reloadDiagnostics = [...reported, ...issues];
        record.diagnostics.push(...issues);
        const errors = record.reloadDiagnostics.filter(({ type }) => type === "error");
        if (errors.length) throw new Error(errors.map(({ message }) => message).join("\n"));
      });
      const settled = pending.then(
        () => {},
        () => {},
      );
      record.reloading = settled;
      record.submissions.add(settled);
      publish();
      try {
        await pending;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(
          `Reload failed: ${message} Resources may have changed; check before retrying.`,
          {
            cause: error,
          },
        );
      } finally {
        record.submissions.delete(settled);
        record.reloading = undefined;
        finishPreflight();
        publish();
      }
    },
    async exportSession(request: ExportSessionRequest) {
      const { record, session } = selected(request.sessionId);
      if (
        record.stopping ||
        record.navigating ||
        record.preflighting ||
        record.compacting ||
        record.compactionFlush ||
        session.isCompacting ||
        !session.isIdle ||
        record.submissions.size ||
        record.modelChanges.size ||
        hasPendingRequests(record) ||
        hasPendingRecall(request.sessionId) ||
        session.pendingMessageCount ||
        record.compactionMessages.length
      )
        throw new Error("Wait for the conversation and queue recall to settle before exporting.");
      assertRetainedHistory({ parseSessionEntries }, record.manager, record.existedAtOpen);
      const path = exportPath(record.manager.getCwd(), request);
      assertExportTarget(path);
      const finishPreflight = beginPreflight(record);
      publish();
      try {
        await trackRuntimeOperation(
          record,
          exportBranch(session, path, request.format, request.overwrite),
        );
        return { sessionId: request.sessionId, path };
      } finally {
        finishPreflight();
        publish();
      }
    },
    prepareImport(sessionId: string, path: string) {
      const { record } = selected(sessionId);
      assertRetainedHistory({ parseSessionEntries }, record.manager, record.existedAtOpen);
      return { sessionId, ...prepareSessionImport(record.manager, path, assertImportTarget) };
    },
    async compact(sessionId: string, instructions?: string) {
      const { record, session } = selected(sessionId);
      if (
        record.stopping ||
        record.navigating ||
        record.preflighting ||
        record.compacting ||
        record.compactionFlush ||
        session.isCompacting ||
        !session.isIdle ||
        record.submissions.size ||
        record.modelChanges.size ||
        hasPendingRequests(record) ||
        hasPendingRecall(sessionId) ||
        session.pendingMessageCount ||
        record.compactionMessages.length
      )
        throw new Error("Wait for the conversation and queue recall to settle before compacting.");
      assertRetainedHistory({ parseSessionEntries }, record.manager, record.existedAtOpen);
      const finishPreflight = beginPreflight(record);
      const unsubscribe = session.subscribe((event) => {
        if (event.type === "compaction_start" && event.reason === "manual") {
          finishPreflight();
          publish();
        }
      });
      const pending = session.compact(instructions);
      const settled = pending.then(
        () => {},
        () => {},
      );
      record.submissions.add(settled);
      publish();
      try {
        await pending;
      } finally {
        unsubscribe();
        record.submissions.delete(settled);
        finishPreflight();
        publish();
      }
    },
    async paths({ sessionId, prefix }: SessionPathsRequest) {
      const { record, session } = selected(sessionId);
      const { items, warnings } = await suggestPaths(record.manager.getCwd(), prefix);
      if (selected(sessionId).record !== record || record.session !== session)
        throw new Error("The conversation changed while loading suggestions.");
      return { sessionId, items, warnings };
    },
    async commandArguments({ sessionId, command, prefix }: CommandArgumentsRequest) {
      const { record, session } = selected(sessionId);
      if (
        !sessionCommands(session, sessionId).commands.some(
          (item) => item.source === "extension" && item.name === command,
        )
      )
        throw new Error(`The /${command} extension command is unavailable.`);
      const getCompletions = session.extensionRunner.getCommand(command)?.getArgumentCompletions;
      const items = getCompletions
        ? await trackRuntimeOperation(record, Promise.resolve(getCompletions(prefix)))
        : null;
      if (selected(sessionId).record !== record || record.session !== session)
        throw new Error("The conversation changed while loading suggestions.");
      if (items !== null && !Array.isArray(items))
        throw new Error("The extension returned invalid argument suggestions.");
      return validateCommandArguments({
        sessionId,
        items:
          items?.map(({ value, label, description }) => ({
            value,
            label,
            ...(description === undefined ? {} : { description }),
          })) ?? [],
      });
    },
  };
}

export function validateCommand(session: AgentSession, text: string) {
  const command = text.trim();
  if (!command.startsWith("/")) return text;
  const space = command.indexOf(" ");
  const name = command.slice(1, space === -1 ? undefined : space);
  if ((name === "model" || name === "thinking") && space !== -1) {
    throw new Error(`Arguments to /${name} are not supported here. Use /${name} to choose.`);
  }
  if (interactiveCommands.has(name)) {
    throw new Error(`The /${name} command is not supported here.`);
  }
  if (session.extensionRunner.getCommand(name)) return command;
  if (
    name.startsWith("skill:") &&
    session.resourceLoader.getSkills().skills.some((skill) => skill.name === name.slice(6))
  )
    return command;
  const templateName = /^\/([^\s]+)(?:\s+[\s\S]*)?$/.exec(command)?.[1];
  if (
    templateName &&
    !interactiveCommands.has(templateName) &&
    session.promptTemplates.some((template) => template.name === templateName)
  )
    return command;
  throw new Error(`Unknown command: /${name}`);
}

export function guardSkillExpansion(session: AgentSession) {
  return session.extensionRunner.onError((error) => {
    // Pi otherwise sends the unexpanded command after a skill read failure.
    if (error.event === "skill_expansion") throw new Error(`Cannot expand skill: ${error.error}`);
  });
}

export async function promptWithCommandErrors(
  session: AgentSession,
  text: string,
  options: NonNullable<Parameters<AgentSession["prompt"]>[1]>,
) {
  const space = text.indexOf(" ");
  const name = text.startsWith("/") ? text.slice(1, space === -1 ? undefined : space) : "";
  let failure: string | undefined;
  const stopGuard = guardSkillExpansion(session);
  const unsubscribe = session.extensionRunner.onError((error) => {
    if (error.event === "command" && error.extensionPath === `command:${name}`) {
      failure = error.error;
    }
  });
  try {
    await session.prompt(text, {
      ...options,
      preflightResult: (disposition) => {
        stopGuard();
        unsubscribe();
        if (!failure) options.preflightResult?.(disposition);
      },
    });
    if (failure) {
      throw new Error(
        `${failure} The command may already have taken actions; check before retrying.`,
      );
    }
  } finally {
    stopGuard();
    unsubscribe();
  }
}
