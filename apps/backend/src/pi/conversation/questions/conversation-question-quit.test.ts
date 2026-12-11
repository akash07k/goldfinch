import { afterEach, expect, it, spyOn } from "bun:test";
import { ProjectTrustStore } from "@earendil-works/pi-coding-agent";
import { createConversation } from "../conversation";
import { createQuestionJournal } from "../../extensions/question-journal";
import { createQuestionRequests } from "../../extensions/question-requests";
import * as piSession from "../../sessions/session";
import { cleanupFixtures, fixture, loadFaux } from "../../test-fixture";

afterEach(cleanupFixtures);

it.each(["before", "after"] as const)(
  "handles a question arriving %s Quit is confirmed",
  async (arrival) => {
    const { root, cwd, agentDir, manager } = await fixture();
    new ProjectTrustStore(agentDir).set(cwd, true);
    const { fauxProvider, fauxAssistantMessage } = await loadFaux();
    const provider = fauxProvider();
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    provider.setResponses([
      async () => {
        entered.resolve();
        await release.promise;
        return fauxAssistantMessage(
          [
            {
              type: "toolCall",
              id: "question",
              name: "ask_user",
              arguments: {
                message: "Question",
                requestedSchema: {
                  fieldOrder: ["reason"],
                  properties: { reason: { type: "string" } },
                },
              },
            },
          ],
          { stopReason: "toolUse" },
        );
      },
      fauxAssistantMessage("Continuing."),
    ]);
    const original = piSession.startPiSession;
    const start = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
      const result = await original(options);
      if (result) result.session.agent.streamFunction = provider.provider.streamSimple;
      return result;
    });
    const ready = Promise.withResolvers<void>();
    const questions = createQuestionRequests(createQuestionJournal(root), (error) => {
      throw error;
    });
    const conversation = createConversation(
      (event) => {
        if (event.type === "conversation-state" && event.session?.questions?.length)
          ready.resolve();
      },
      (error) => {
        throw error;
      },
      undefined,
      undefined,
      questions,
    );
    try {
      expect(await conversation.open(manager)).toBe(true);
      const prompting = conversation.prompt(manager.getSessionId(), "Ask");
      await entered.promise;
      expect(conversation.prepareQuit()).toHaveLength(1);
      if (arrival === "after") conversation.finishEditorQuit(conversation.editorQuitToken());
      release.resolve();
      if (arrival === "before") {
        await Promise.race([
          ready.promise,
          prompting.then(() => {
            throw new Error("Pi finished without asking.");
          }),
        ]);
        conversation.finishEditorQuit(conversation.editorQuitToken());
        expect(questions.pending(manager.getSessionId())).toHaveLength(1);
        conversation.cancelQuit();
        const request = questions.pending(manager.getSessionId())[0]!;
        expect(
          await conversation.respondQuestion({
            sessionId: request.sessionId,
            id: request.id,
            submissionId: "answer",
            response: { outcome: "cancelled" },
          }),
        ).toEqual({ status: "accepted" });
      } else {
        await prompting;
        expect(questions.pending(manager.getSessionId())).toEqual([]);
        conversation.cancelQuit();
      }
      await prompting;
    } finally {
      release.resolve();
      try {
        await conversation.close();
      } finally {
        start.mockRestore();
      }
    }
  },
  15_000,
);
