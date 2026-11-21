import type { AgentSession, ExtensionError } from "@earendil-works/pi-coding-agent";

export async function shutdownSession(session: AgentSession) {
  const errors: ExtensionError[] = [];
  const unsubscribe = session.extensionRunner.onError((error) => {
    if (error.event === "session_shutdown") errors.push(error);
  });
  try {
    await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
    return errors;
  } finally {
    unsubscribe();
  }
}
