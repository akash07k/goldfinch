import type { ProjectTrustAnswer } from "../../sessions/trust";
import type { ConversationRuntime } from "./conversation-runtime";

export function projectTrustPrompt(record: ConversationRuntime) {
  return async (
    cwd: string,
    parent: string | undefined,
  ): Promise<ProjectTrustAnswer | undefined> => {
    const answer = await record.inputs.ask({
      method: "project-trust",
      title: `Trust project resources in ${cwd}?`,
      ...(parent ? { parent } : {}),
    });
    if (answer === "trust-session") record.sessionProjectTrust = true;
    else if (answer === "deny-session") record.sessionProjectTrust = false;
    if (
      typeof answer === "boolean" ||
      answer === "trust-session" ||
      answer === "deny-session" ||
      answer === "trust-parent" ||
      answer === undefined
    )
      return answer;
    throw new Error("Invalid project trust response.");
  };
}
