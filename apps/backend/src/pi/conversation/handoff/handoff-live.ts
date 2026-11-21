import type { AgentSession } from "@earendil-works/pi-coding-agent";

export async function liveHandoff(session: AgentSession, goal: string, signal: AbortSignal) {
  if (signal.aborted) throw new Error("Handoff generation canceled.");
  const previousLeaf = session.sessionManager.getLeafId();
  let stopping: Promise<{ ok: true } | { ok: false; error: unknown }> | undefined;
  const unsubscribe = session.subscribe((event) => {
    if (event.type === "agent_start" && signal.aborted && !stopping) {
      stopping = session.abort().then(
        () => ({ ok: true }),
        (error: unknown) => ({ ok: false, error }),
      );
    }
  });
  let promptFailure: { error: unknown } | undefined;
  try {
    await session.prompt(
      `Write a self-contained prompt for a new conversation. Summarize relevant context, decisions, files, and the next task. Output only the prompt.\n\nInstructions: ${goal}`,
      { expandPromptTemplates: false },
    );
  } catch (error) {
    promptFailure = { error };
  } finally {
    unsubscribe();
  }
  const result = await stopping;
  if (result && !result.ok)
    throw new Error("Could not stop handoff generation.", { cause: result.error });
  if (promptFailure) {
    if (signal.aborted)
      throw new Error("Handoff generation canceled.", { cause: promptFailure.error });
    throw promptFailure.error;
  }
  if (signal.aborted) throw new Error("Handoff generation canceled.");
  const branch = session.sessionManager.getBranch();
  const previousIndex = previousLeaf ? branch.findIndex((entry) => entry.id === previousLeaf) : -1;
  if (previousLeaf && previousIndex < 0)
    throw new Error("The source history changed during handoff generation.");
  const writingTurn = branch.slice(previousIndex + 1);
  const promptIndex = writingTurn.findIndex(
    (entry) => entry.type === "message" && entry.message.role === "user",
  );
  if (promptIndex < 0) throw new Error("The handoff writing turn did not start.");
  const answer = writingTurn
    .slice(promptIndex + 1)
    .findLast((entry) => entry.type === "message" && entry.message.role === "assistant");
  if (!answer || answer.type !== "message" || answer.message.role !== "assistant")
    throw new Error("The handoff writer did not produce a response.");
  if (answer.message.stopReason !== "stop")
    throw new Error(
      answer.message.errorMessage || "The handoff writer did not finish successfully.",
    );
  const prompt = answer.message.content
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("\n")
    .trim();
  if (!prompt) throw new Error("The handoff writer returned an empty prompt.");
  return { prompt };
}
