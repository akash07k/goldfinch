import { createAgentSession, SessionManager } from "@earendil-works/pi-coding-agent";
import { createQuestionFormTool } from "../../../extensions/question-form-tool";
import { createQuestionJournal } from "../../../extensions/question-journal";
import { createQuestionRequests } from "../../../extensions/question-requests";
import { guardFixtureNetwork, loadFaux } from "../../../test-fixture";
import { waitLimitMs } from "../../../../test-support/wait";

const [cwd, sessionFile, mode, root] = process.argv.slice(2);
if (!cwd || !sessionFile || !root || (mode !== "pending" && mode !== "answered")) {
  throw new Error("Missing interrupted-question fixture arguments.");
}
guardFixtureNetwork();
let stage = "start";
function markStage(next: string) {
  stage = next;
  console.error(`interrupted-question stage: ${stage}`);
}
markStage("start");
const timeout = setTimeout(() => {
  console.error(`Interrupted-question fixture timed out during ${stage}.`);
  process.exit(1);
}, waitLimitMs);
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
  markStage("question");
  if (mode === "pending") exitAtBoundary();
  else {
    queueMicrotask(() => {
      markStage("answer");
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
  markStage("wait");
  waitStarted = true;
  exitAfterAnswer();
  return new Promise(() => {});
});
markStage("session");
const { session } = await createAgentSession({
  cwd,
  sessionManager: manager,
  customTools: [createQuestionFormTool(requests, manager.getSessionId(), notify)],
});
markStage("extensions");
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
markStage("provider");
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
          fields: [{ key: "reason", kind: "text", title: "Why?" }],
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
markStage("prompt");
await session.prompt("Ask");
throw new Error("Fixture completed instead of exiting at the interruption boundary.");
