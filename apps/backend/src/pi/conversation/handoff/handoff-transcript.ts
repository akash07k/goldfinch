import type { SessionManager } from "@earendil-works/pi-coding-agent";

const transcriptLimit = 24_000;

export function handoffTranscript(manager: SessionManager) {
  const summaries: string[] = [];
  const messages: string[] = [];
  for (const message of manager.buildSessionContext().messages) {
    if (message.role === "compactionSummary") {
      summaries.push(`summary of earlier conversation:\n${message.summary}`);
    } else if (message.role === "branchSummary") {
      messages.push(`summary of a branch this conversation came back from:\n${message.summary}`);
    } else if (message.role === "user" || message.role === "assistant") {
      const text =
        typeof message.content === "string"
          ? message.content
          : message.content
              .filter((part) => part.type === "text")
              .map((part) => part.text)
              .join("\n");
      if (text.trim()) messages.push(`${message.role}:\n${text}`);
    }
  }
  const summary = Array.from(summaries.join("\n\n"));
  const recent = Array.from(messages.join("\n\n"));
  // A compaction summary stands for everything older, so recent messages cannot crowd it out.
  const summaryLength = Math.min(
    summary.length,
    Math.max(transcriptLimit / 2, transcriptLimit - recent.length - 2),
  );
  const recentLength = transcriptLimit - summaryLength - (summaryLength ? 2 : 0);
  return {
    text: [summary.slice(0, summaryLength).join(""), recent.slice(-recentLength).join("")]
      .filter(Boolean)
      .join("\n\n"),
    truncated: summary.length > summaryLength || recent.length > recentLength,
  };
}
