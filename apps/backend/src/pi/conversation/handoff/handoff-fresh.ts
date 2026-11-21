import type { AgentSession } from "@earendil-works/pi-coding-agent";
import { handoffTranscript } from "./handoff-transcript";

const instructions = `Write a self-contained prompt for a new conversation.
Summarize the relevant context, decisions, files, and next task. Output only the prompt.`;

export async function freshHandoff(
  session: AgentSession,
  writer: { provider: string; id: string },
  goal: string,
  signal: AbortSignal,
) {
  const model = session.modelRuntime.getModel(writer.provider, writer.id);
  if (!model) throw new Error(`Writer model ${writer.provider}/${writer.id} is not available.`);
  const transcript = handoffTranscript(session.sessionManager);
  if (!transcript.text) throw new Error("There is no conversation text to hand off.");
  if (signal.aborted) throw new Error("Handoff generation canceled.");
  const response = await session.modelRuntime
    .completeSimple(
      model,
      {
        systemPrompt: instructions,
        messages: [
          {
            role: "user",
            content: `Conversation:\n${transcript.text}\n\nInstructions for the new conversation:\n${goal}`,
            timestamp: Date.now(),
          },
        ],
      },
      { signal, cacheRetention: "none" },
    )
    .catch((error: unknown) => {
      if (signal.aborted) throw new Error("Handoff generation canceled.", { cause: error });
      throw error;
    });
  if (signal.aborted || response.stopReason === "aborted")
    throw new Error("Handoff generation canceled.");
  if (response.stopReason !== "stop")
    throw new Error(response.errorMessage || "The handoff writer did not finish successfully.");
  const prompt = response.content
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("\n")
    .trim();
  if (!prompt) throw new Error("The handoff writer returned an empty prompt.");
  return { prompt, truncated: transcript.truncated };
}
