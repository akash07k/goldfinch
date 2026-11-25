import { defaultSettings, type ClassifiedConversationFeedback } from "contracts";
import { createFoundationHandler, type ServerOperation } from "../foundation";

export function createHandler(root: string, onSessionName?: (id: string, name?: string) => void) {
  const errors: Error[] = [];
  const operations: ServerOperation[] = [];
  const feedback: ClassifiedConversationFeedback[] = [];
  const handler = createFoundationHandler(
    () => ({ type: "foundation-state", appVersion: "0.1.0", settings: defaultSettings }),
    () => "http://127.0.0.1:1234",
    (error, operation) => {
      errors.push(error);
      operations.push(operation);
    },
    async () => {
      throw new Error("Unexpected settings action");
    },
    root,
    async () => {
      throw new Error("Unexpected settings action");
    },
    async () => {
      throw new Error("Unexpected session roots action");
    },
    async () => {
      throw new Error("Unexpected navigation action");
    },
    async () => {
      throw new Error("Unexpected accessibility action");
    },
    (event) => {
      if (!("sessionId" in event)) throw new Error("Unexpected app-wide feedback");
      feedback.push(event);
    },
    undefined,
    undefined,
    undefined,
    undefined,
    onSessionName,
  );
  const post = async (path: string, value: unknown) =>
    handler.app.request(`http://127.0.0.1:1234/api/conversation/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(value),
    });
  return { handler, errors, operations, post, feedback };
}

export async function waitFor<T>(read: () => T | undefined) {
  const deadline = Date.now() + 2000;
  while (true) {
    const result = read();
    if (result !== undefined) return result;
    if (Date.now() > deadline) throw new Error("Timed out waiting for fixture");
    await Bun.sleep(5);
  }
}
