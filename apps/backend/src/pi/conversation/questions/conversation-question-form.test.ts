import { afterEach, expect, it, spyOn } from "bun:test";
import { join } from "node:path";
import { ProjectTrustStore, SessionManager } from "@earendil-works/pi-coding-agent";
import { conversationRoutes } from "../../../server/conversation/conversation-routes";
import { createQuestionJournal } from "../../extensions/question-journal";
import { createQuestionRequests } from "../../extensions/question-requests";
import * as piSession from "../../sessions/session";
import { cleanupFixtures, fixture, loadFaux } from "../../test-fixture";
import { createConversation } from "../conversation";
import { restoreRecordedQuestions } from "./question-recorded-history";

afterEach(cleanupFixtures);

it.each(["answer", "stop", "close"] as const)(
  "routes question answers to Pi and preserves journal settlement during %s",
  async (mode) => {
    const { root, cwd, agentDir } = await fixture();
    new ProjectTrustStore(agentDir).set(cwd, true);
    const manager = SessionManager.create(cwd, join(root, "history"));
    const { fauxProvider, fauxAssistantMessage } = await loadFaux();
    const provider = fauxProvider();
    provider.setResponses([
      fauxAssistantMessage(
        [
          {
            type: "toolCall",
            id: "question-call",
            name: "ask_user",
            arguments: {
              message: "Choose",
              fields: [
                {
                  key: "enabled",
                  kind: "boolean",
                  title: null,
                  description: null,
                  options: null,
                  defaultValue: false,
                  defaultValues: null,
                  allowComment: null,
                  required: null,
                  strict: null,
                },
              ],
            },
          },
        ],
        { stopReason: "toolUse" },
      ),
      fauxAssistantMessage("Continuing."),
    ]);
    const original = piSession.startPiSession;
    const start = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
      const result = await original(options);
      if (result) result.session.agent.streamFunction = provider.provider.streamSimple;
      return result;
    });
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const journal = createQuestionJournal(root);
    const failures: Error[] = [];
    const questions = createQuestionRequests(
      {
        ...journal,
        async persist(record) {
          entered.resolve();
          await release.promise;
          return journal.persist(record);
        },
      },
      (error) => failures.push(error),
    );

    const ready = Promise.withResolvers<void>();
    const conversation = createConversation(
      (event) => {
        if (event.type === "conversation-state" && event.session?.questions?.length)
          ready.resolve();
      },
      (error) => failures.push(error),
      undefined,
      undefined,
      questions,
    );
    const routes = conversationRoutes(conversation, (error) => failures.push(error));
    try {
      expect(await conversation.open(manager)).toBe(true);
      const prompting = conversation.prompt(manager.getSessionId(), "Ask");
      await Promise.race([
        ready.promise,
        prompting.then(() => {
          throw new Error("Pi finished without asking.");
        }),
      ]);
      const request = conversation.snapshot().session?.questions?.[0];
      if (!request) throw new Error("Missing question.");
      const response = {
        outcome: "answered" as const,
        answers: { enabled: { kind: "value" as const, value: false } },
      };
      const submission = {
        sessionId: manager.getSessionId(),
        id: request.id,
        submissionId: "submission",
        response,
      };
      const post = () =>
        routes.request("/question-response", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(submission),
        });
      const pendingResponse = post();
      await entered.promise;
      let stopped = false;
      const stopping =
        mode !== "answer"
          ? (mode === "stop"
              ? conversation.stop(manager.getSessionId())
              : conversation.close()
            ).then(() => {
              stopped = true;
            })
          : undefined;
      await Promise.resolve();
      if (stopping) expect(stopped).toBe(false);
      release.resolve();
      expect(await (await pendingResponse).json()).toEqual({ status: "accepted" });
      await stopping;
      await prompting;
      expect(await (await post()).json()).toEqual({ status: "accepted" });
      expect((await journal.list()).records[0]).toMatchObject({
        requestId: request.id,
        toolCallId: "question-call",
        submissionId: "submission",
        response,
      });
      if (mode === "answer") {
        expect(manager.getBranch()).toContainEqual(
          expect.objectContaining({
            message: expect.objectContaining({
              role: "toolResult",
              toolCallId: "question-call",
              details: expect.objectContaining({
                sessionId: manager.getSessionId(),
                requestId: request.id,
                submissionId: "submission",
                form: request.form,
                response,
              }),
            }),
          }),
        );
        const saved = (await journal.list()).records[0];
        if (!saved) throw new Error("Missing saved answer.");
        await conversation.close();
        expect(await journal.dismiss(saved)).toBe("removed");
        const sessionFile = manager.getSessionFile();
        if (!sessionFile) throw new Error("Missing session file.");
        for (const mismatch of [
          "tool-call",
          "answer",
          "arguments",
          "invalid-arguments",
          "recorded-form",
        ] as const) {
          const tampered = SessionManager.open(sessionFile, undefined, cwd);
          const toolResult = tampered
            .getEntries()
            .find(
              (entry) =>
                entry.type === "message" &&
                entry.message.role === "toolResult" &&
                entry.message.toolName === "ask_user",
            );
          if (
            !toolResult ||
            toolResult.type !== "message" ||
            toolResult.message.role !== "toolResult"
          )
            throw new Error("Missing question result.");
          if (mismatch === "tool-call") toolResult.message.toolCallId = "different-call";
          if (mismatch === "answer") toolResult.message.content = [{ type: "text", text: "{}" }];
          if (mismatch === "recorded-form") {
            const details: unknown = toolResult.message.details;
            if (!details || typeof details !== "object" || !("form" in details))
              throw new Error("Missing recorded form.");
            details.form = { ...saved.form, message: "Another question" };
          }
          if (mismatch === "arguments" || mismatch === "invalid-arguments") {
            const assistant = tampered
              .getEntries()
              .find((entry) => entry.type === "message" && entry.message.role === "assistant");
            if (
              !assistant ||
              assistant.type !== "message" ||
              assistant.message.role !== "assistant"
            )
              throw new Error("Missing assistant message.");
            const call = assistant.message.content.find((part) => part.type === "toolCall");
            if (!call || call.type !== "toolCall") throw new Error("Missing tool call.");
            call.arguments =
              mismatch === "arguments"
                ? { message: "Another question", fields: [] }
                : {
                    message: "Choose",
                    fields: [{ key: "enabled", kind: "boolean", defaultValue: "false" }],
                  };
          }
          const rejected = createQuestionRequests(journal, (error) => failures.push(error));
          const rejectedErrors: Error[] = [];
          await restoreRecordedQuestions(tampered, rejected, (error) => rejectedErrors.push(error));
          expect(rejectedErrors).toHaveLength(1);
          expect(await rejected.submit(submission, { kind: "user" })).toEqual({
            status: "unknown",
          });
        }

        const reopenedRequests = createQuestionRequests(journal, (error) => failures.push(error));
        const reopened = createConversation(
          () => {},
          (error) => failures.push(error),
          undefined,
          undefined,
          reopenedRequests,
        );
        try {
          expect(await reopened.open(SessionManager.open(sessionFile, undefined, cwd))).toBe(true);
          expect(await reopenedRequests.submit(submission, { kind: "user" })).toEqual({
            status: "accepted",
          });
          expect(
            await reopenedRequests.submit(
              { ...submission, submissionId: "another" },
              { kind: "user" },
            ),
          ).toEqual({ status: "settled" });
        } finally {
          await reopened.close();
        }
      }
      expect(failures).toEqual([]);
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

it("does not publish a question that finishes initializing after stop", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const manager = SessionManager.create(cwd, join(root, "history"));
  const { fauxProvider, fauxAssistantMessage } = await loadFaux();
  const provider = fauxProvider();
  provider.setResponses([
    fauxAssistantMessage(
      [
        {
          type: "toolCall",
          id: "question-call",
          name: "ask_user",
          arguments: { message: "Choose", fields: [] },
        },
      ],
      { stopReason: "toolUse" },
    ),
  ]);
  const original = piSession.startPiSession;
  const start = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
    const result = await original(options);
    if (result) result.session.agent.streamFunction = provider.provider.streamSimple;
    return result;
  });
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const journal = createQuestionJournal(root);
  const failures: Error[] = [];
  const questions = createQuestionRequests(
    {
      ...journal,
      async list() {
        entered.resolve();
        await release.promise;
        return journal.list();
      },
    },
    (error) => failures.push(error),
  );
  const published: string[] = [];
  const conversation = createConversation(
    (event) => {
      if (event.type === "conversation-state")
        published.push(...(event.session?.questions ?? []).map((question) => question.id));
    },
    (error) => failures.push(error),
    undefined,
    undefined,
    questions,
  );
  try {
    expect(await conversation.open(manager)).toBe(true);
    const prompting = conversation.prompt(manager.getSessionId(), "Ask");
    await Promise.race([
      entered.promise,
      prompting.then(() => {
        throw new Error("Pi finished without asking.");
      }),
    ]);
    const stopping = conversation.stop(manager.getSessionId());
    release.resolve();
    await stopping;
    await prompting;
    expect(published).toEqual([]);
    expect(conversation.snapshot().session?.questions).toEqual([]);
    expect(failures).toEqual([]);
  } finally {
    release.resolve();
    try {
      await conversation.close();
    } finally {
      start.mockRestore();
    }
  }
}, 15_000);
