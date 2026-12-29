import {
  formatSkillsForPrompt,
  type AgentSession,
  type ExtensionFactory,
  type NormalizedBuildSystemPromptOptions,
} from "@earendil-works/pi-coding-agent";

export const questionGuidance = [
  "For unresolved material decisions or missing required authorization, gather relevant evidence and explain consequential choices before asking the user. Reuse applicable authorization; make routine decisions independently.",
  "Use ask_user when available, or ask in the conversation otherwise. Batch independent decisions only when their prerequisites are settled. Wait for the answer before taking dependent action; do not batch dependent actions with a question. Independent authorized work may continue.",
  "A declined, cancelled, skipped, or interrupted question is not an answer or authorization. Do not assume a default or immediately repeat the question. Avoid requesting unnecessary sensitive information or secrets.",
].join("\n\n");

export function createQuestionPromptIntegration() {
  let options: NormalizedBuildSystemPromptOptions | undefined;
  let forcedPrompt: string | undefined;
  let activeTools: (() => string[]) | undefined;
  const extension: ExtensionFactory = (pi) => {
    activeTools = () => pi.getActiveTools();
    pi.on("before_agent_start", (event) => {
      options = event.systemPromptOptions;
      forcedPrompt = options.forceSystemPrompt;
      if (forcedPrompt !== undefined)
        return { systemPrompt: `${forcedPrompt}\n\n${questionGuidance}` };
    });

    pi.on("context_with_system", (event, ctx) => {
      if (event.messages[0]?.role === "system") return;
      const restored = ctx.sessionManager
        .buildSessionProjection()
        .messages.filter((message) => message.role === "system");
      if (restored.length === 0) throw new Error("Cannot restore the session system prompt.");
      const missing = event.messages.some((message) => message.role === "system")
        ? restored.slice(0, 1)
        : restored;
      return { messages: [...missing, ...event.messages] };
    });
  };

  function installProjection(session: AgentSession) {
    const previous = session.agent.transformContext;
    session.agent.transformContext = async (messages, signal) => {
      const transformed = previous ? await previous(messages, signal) : messages;
      if (!options || !activeTools)
        throw new Error("Cannot locate the current question prompt state.");
      const head = transformed[0];
      if (head?.role !== "system") throw new Error("Cannot locate the session system prompt.");
      const visible = new Set<string>();
      const sections = new Map<string, string>();
      const content: string[] = [];
      for (const message of transformed) {
        if (message.role !== "system") continue;
        if (typeof message.content === "string" && message.content) content.push(message.content);
        for (const tool of message.toolsRemoved ?? []) visible.delete(tool.name);
        for (const tool of message.toolsAdded ?? []) visible.add(tool.name);
        for (const [name, value] of Object.entries(message.sections ?? {})) {
          if (value === null) sections.delete(name);
          else sections.set(name, value);
        }
      }
      const selected = activeTools();
      const readers = ["read", "bash"] as const;
      const reader =
        readers.find((name) => visible.has(name)) ??
        (readers.some((name) => selected.includes(name)) ? "indirect" : undefined);
      const skill = options.skills.filter(({ name }) => name === "goldfinch-decision-gate");
      const skillPrompt = reader ? formatSkillsForPrompt(skill, reader) : "";
      // Pi replaces its run options between turns, so reconcile after its request projection.
      if (forcedPrompt !== undefined)
        return [
          { ...head, content: `${forcedPrompt}\n\n${questionGuidance}${skillPrompt}` },
          ...transformed.slice(1),
        ];
      const existing = [
        ...content,
        ...Array.from(sections)
          .filter(([name]) => name !== "goldfinch_questions")
          .map(([, value]) => value),
      ].join("\n");
      const skillEntry = skillPrompt.match(/<skill>[\s\S]*?<\/skill>/)?.[0];
      const skillListed =
        skillEntry !== undefined &&
        (existing.match(/<available_skills>[\s\S]*?<\/available_skills>/g) ?? []).some((list) =>
          list.includes(skillEntry),
        );
      const guidance =
        (existing.includes(questionGuidance) ? "" : questionGuidance) +
        (skillListed ? "" : skillPrompt);
      if ((sections.get("goldfinch_questions") ?? "") === guidance) return transformed;
      const index = transformed.findLastIndex((message) => message.role === "system");
      const system = transformed[index];
      if (system?.role !== "system") throw new Error("Cannot locate the session system prompt.");
      const updated = transformed.slice();
      updated[index] = {
        ...system,
        sections: { ...system.sections, goldfinch_questions: guidance || null },
      };
      return updated;
    };
  }

  return { extension, installProjection };
}
