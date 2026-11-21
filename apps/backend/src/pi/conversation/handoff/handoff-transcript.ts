import type { SessionManager } from "@earendil-works/pi-coding-agent";

const transcriptLimit = 24_000;

export function handoffTranscript(manager: SessionManager) {
  const messages = manager.buildSessionContext().messages.flatMap((message) => {
    if (message.role !== "user" && message.role !== "assistant") return [];
    const text =
      typeof message.content === "string"
        ? message.content
        : message.content
            .filter((part) => part.type === "text")
            .map((part) => part.text)
            .join("\n");
    return text.trim() ? [`${message.role}:\n${text}`] : [];
  });
  const characters = Array.from(messages.join("\n\n"));
  return {
    text: characters.slice(-transcriptLimit).join(""),
    truncated: characters.length > transcriptLimit,
  };
}
