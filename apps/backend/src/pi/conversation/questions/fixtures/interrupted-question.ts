import { createAgentSession, SessionManager } from "@earendil-works/pi-coding-agent";
import { createAskUserTool } from "../../../extensions/ask-user";
import { createInputRequests } from "../../../extensions/input";
import { guardFixtureNetwork, loadFaux } from "../../../test-fixture";

const [cwd, sessionFile, mode] = process.argv.slice(2);
if (!cwd || !sessionFile || (mode !== "pending" && mode !== "answered")) {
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
const inputs = createInputRequests(manager.getSessionId(), () => {
  const request = inputs.pending()[0];
  if (!request) return;
  if (mode === "pending") exitAtBoundary();
  else {
    queueMicrotask(() =>
      inputs.respond(request.sessionId, request.id, {
        answers: [{ selected: [], custom: "Because", comment: "", skipped: false }],
      }),
    );
  }
});
Reflect.set(globalThis, "__goldfinchWaitTool", () => {
  waitStarted = true;
  exitAfterAnswer();
  return new Promise(() => {});
});
const { session } = await createAgentSession({
  cwd,
  sessionManager: manager,
  customTools: [createAskUserTool(inputs)],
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
        arguments: { title: "Question", questions: [{ kind: "text", question: "Why?" }] },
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
