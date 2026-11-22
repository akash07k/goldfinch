import { randomUUID } from "node:crypto";
import { beginPreflight, type ConversationRuntime } from "../../lifecycle/conversation-runtime";
import { persistShellHistory } from "./shell-persistence";

export function executeShell(
  record: ConversationRuntime,
  text: string,
  onAccepted: (() => void) | undefined,
  publish: () => void,
) {
  const session = record.session;
  if (!session) throw new Error("The conversation is no longer open.");
  if (
    record.compacting ||
    record.compactionFlush ||
    record.modelChanges.size ||
    session.isCompacting ||
    (!session.isIdle && !session.isStreaming)
  )
    throw new Error("Wait for the conversation to settle before running a shell command.");
  const excludeFromContext = text.startsWith("!!");
  const command = text.slice(excludeFromContext ? 2 : 1).trim();
  if (!command) throw new Error("Enter a shell command after ! or !!.");
  const finishPreflight = beginPreflight(record);
  record.shellRunning = true;
  const pending = Promise.resolve().then(async () => {
    if (record.stopping) throw new Error("Shell command stopped before execution.");
    const hooked = await session.extensionRunner.emitUserBash({
      type: "user_bash",
      command,
      excludeFromContext,
      cwd: record.manager.getCwd(),
    });
    if (record.stopping && !hooked?.result)
      throw new Error("Shell command stopped before execution.");
    const result =
      hooked?.result ??
      (await session.executeBash(command, undefined, {
        excludeFromContext,
        operations: hooked?.operations,
      }));
    if (hooked?.result) session.recordBashResult(command, result, { excludeFromContext });
    if (session.hasPendingBashMessages) {
      (record.pendingShellResults ??= []).push({
        id: `shell:${randomUUID()}`,
        command,
        result,
        excludeFromContext,
        timestamp: Date.now(),
      });
    }
    try {
      persistShellHistory(record.manager, record.existedAtOpen);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(
        `Shell command ran, but its history could not be saved: ${detail} Check before retrying.`,
        { cause: error },
      );
    }
    if (result.cancelled)
      throw new Error("Shell command canceled. Check its output before retrying.");
    if (result.exitCode !== 0)
      throw new Error(
        `Shell command failed${result.exitCode === undefined ? "" : ` with exit code ${result.exitCode}`}. Check its output before retrying.`,
      );
    if (record.stopping)
      throw new Error("Shell command finished after Stop. Check its output before retrying.");
    onAccepted?.();
  });
  const settled = pending.then(
    () => {},
    () => {},
  );
  record.submissions.add(settled);
  publish();
  return pending.finally(() => {
    record.submissions.delete(settled);
    record.shellRunning = false;
    finishPreflight();
    publish();
  });
}
