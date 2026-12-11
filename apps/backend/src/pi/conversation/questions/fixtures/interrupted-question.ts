import { createAgentSession, SessionManager } from "@earendil-works/pi-coding-agent";
import { createQuestionFormTool } from "../../../extensions/question-form-tool";
import { createQuestionJournal } from "../../../extensions/question-journal";
import { createQuestionRequests } from "../../../extensions/question-requests";
import { guardFixtureNetwork, loadFaux } from "../../../test-fixture";

const [cwd, sessionFile, mode, root] = process.argv.slice(2);
if (!cwd || !sessionFile || !root || (mode !== "pending" && mode !== "answered")) {
  throw new Error("Missing interrupted-question fixture arguments.");
}
guardFixtureNetwork();
const timeout = setTimeout(() => {
  console.error("Interrupted-question fixture timed out.");
  process.exit(1);
}, 10_000);
function exitAtBoundary() {
  clearTimeout(timeout);
  process.stdout.write("interrupted\n", () => process.exit(0));
}
let waitStarted = false;
let questionFinished = false;
function exitAfterAnswer() {
  if (waitStarted && questionFinished) exitAtBoundary();
}
const manager = SessionManager.open(sessionFile, undefined, cwd);
const requests = createQuestionRequests(createQuestionJournal(root), (error) => {
  throw error;
});
const notify = () => {
  const request = requests.pending(manager.getSessionId())[0];
  if (!request) return;
  if (mode === "pending") exitAtBoundary();
  else {
    queueMicrotask(() => {
      void requests.submit(
        {
          sessionId: request.sessionId,
          id: request.id,
          submissionId: "answer",
          response: {
            outcome: "answered",
            answers: { reason: { kind: "value", value: "Because" } },
          },
        },
        { kind: "user" },
      );
    });
  }
};
Reflect.set(globalThis, "__goldfinchWaitTool", () => {
  waitStarted = true;
  exitAfterAnswer();
  return new Promise(() => {});
});
const { session } = await createAgentSession({
  cwd,
  sessionManager: manager,
  customTools: [createQuestionFormTool(requests, manager.getSessionId(), notify)],
});
await session.bindExtensions({
  onError: ({ error }) => {
    throw new Error(error);
  },
});
session.subscribe((event) => {
  if (mode === "answered" && event.type === "tool_execution_end" && event.toolName === "ask_user") {
    questionFinished = true;
    exitAfterAnswer();
  }
});
const { fauxProvider, fauxAssistantMessage } = await loadFaux();
const provider = fauxProvider();
provider.setResponses([
  fauxAssistantMessage(
    [
      {
        type: "toolCall",
        id: "question",
        name: "ask_user",
        arguments: {
          message: "Question",
          requestedSchema: {
            fieldOrder: ["reason"],
            properties: { reason: { type: "string", title: "Why?" } },
          },
        },
      },
      ...(mode === "answered"
        ? [{ type: "toolCall" as const, id: "wait", name: "wait_fixture", arguments: {} }]
        : []),
    ],
    { stopReason: "toolUse" },
  ),
]);
session.agent.streamFunction = provider.provider.streamSimple;
await session.prompt("Ask");
throw new Error("Fixture completed instead of exiting at the interruption boundary.");
