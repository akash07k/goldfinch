import { afterEach, expect, it, spyOn } from "bun:test";
import { ProjectTrustStore } from "@earendil-works/pi-coding-agent";
import { createConversation } from "../conversation";
import * as input from "../../extensions/input";
import { cleanupFixtures, fixture } from "../../test-fixture";

afterEach(cleanupFixtures);

it("preserves late questions and prevents new ones after final Quit settlement", async () => {
  const { cwd, agentDir, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const original = input.createInputRequests;
  let requests: ReturnType<typeof input.createInputRequests> | undefined;
  const create = spyOn(input, "createInputRequests").mockImplementation((...args) => {
    requests = original(...args);
    return requests;
  });
  const conversation = createConversation(
    () => {},
    () => {},
  );
  const params = { title: "Question", questions: [{ kind: "text" as const, question: "Why?" }] };
  try {
    expect(await conversation.open(manager)).toBe(true);
    if (!requests) throw new Error("Missing session input requests.");
    expect(conversation.prepareQuit()).toEqual([]);
    const late = requests.askQuestions(params);
    expect(() => conversation.finishEditorQuit(conversation.editorQuitToken())).toThrow(
      /question arrived while quitting/i,
    );
    expect(requests.pending()).toHaveLength(1);
    conversation.cancelQuit();
    expect(conversation.prepareQuit()).toHaveLength(1);
    conversation.finishEditorQuit(conversation.editorQuitToken());
    expect(await requests.askQuestions(params)).toBeUndefined();
    expect(requests.pending()).toHaveLength(1);
    conversation.cancelQuit();
    const next = requests.askQuestions(params);
    expect(requests.pending()).toHaveLength(2);
    requests.cancelAll();
    expect(await late).toBeUndefined();
    expect(await next).toBeUndefined();
  } finally {
    await conversation.close();
    create.mockRestore();
  }
}, 15_000);
