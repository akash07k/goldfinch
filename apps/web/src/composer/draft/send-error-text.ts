export function sendErrorText(message: string, label: string, session?: string) {
  // Shell and compaction outcomes name themselves; a failed command did run.
  if (message.startsWith("Shell command") || message.startsWith("Compaction failed"))
    return session ? `${message} Session: ${session}.` : message;
  return `${label}${session ? ` in session ${session}` : ""}: ${message}`;
}
