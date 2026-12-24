export function sendErrorText(message: string, label: string, session?: string) {
  // Shell outcomes name themselves, and a failed command did run.
  if (message.startsWith("Shell command"))
    return session ? `${message} Session: ${session}.` : message;
  return `${label}${session ? ` in session ${session}` : ""}: ${message}`;
}
