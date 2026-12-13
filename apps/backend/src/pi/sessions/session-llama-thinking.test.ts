import { afterEach, expect, it, spyOn } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ProjectTrustStore } from "@earendil-works/pi-coding-agent";
import { createConversation } from "../conversation/conversation";
import { cleanupFixtures, fixture } from "../test-fixture";

afterEach(cleanupFixtures);

it("uses llama.cpp template thinking levels in the conversation and request", async () => {
  const { cwd, agentDir, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  await writeFile(
    join(agentDir, "auth.json"),
    JSON.stringify({
      "llama.cpp": {
        type: "api_key",
        key: "fixture-key",
        env: { LLAMA_BASE_URL: "http://127.0.0.1:12345" },
      },
    }),
  );
  await writeFile(
    join(agentDir, "settings.json"),
    JSON.stringify({ defaultProvider: "llama.cpp", defaultModel: "local-model" }),
  );
  delete process.env.PI_OFFLINE;
  let requestBody: Record<string, unknown> | undefined;
  const fixtureFetch = Object.assign(
    async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.origin !== "http://127.0.0.1:12345") throw new Error("Unexpected fixture request");
      if (url.pathname === "/models")
        return Response.json({
          data: [{ id: "local-model", status: { value: "loaded" }, meta: { n_ctx: 8192 } }],
        });
      if (url.pathname === "/props")
        return Response.json({
          chat_template_caps: { reasoning_effort_levels: ["low", "medium", "xhigh"] },
        });
      if (url.pathname === "/v1/chat/completions") {
        if (typeof init?.body !== "string") throw new Error("Missing inference request body");
        requestBody = JSON.parse(init.body) as Record<string, unknown>;
        return new Response(
          'data: {"id":"fixture","object":"chat.completion.chunk","created":1,"model":"local-model","choices":[{"index":0,"delta":{"role":"assistant","content":"answer"},"finish_reason":null}]}\n\n' +
            'data: {"id":"fixture","object":"chat.completion.chunk","created":1,"model":"local-model","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n' +
            "data: [DONE]\n\n",
          { headers: { "content-type": "text/event-stream" } },
        );
      }
      throw new Error(`Unexpected fixture request: ${url.pathname}`);
    },
    { preconnect: globalThis.fetch.preconnect },
  );
  const fetch = spyOn(globalThis, "fetch").mockImplementation(fixtureFetch);
  const errors: Error[] = [];
  const conversation = createConversation(
    () => {},
    (error) => errors.push(error),
  );
  try {
    expect(await conversation.open(manager)).toBe(true);
    expect(conversation.snapshot().session?.thinkingLevels).toEqual([
      "off",
      "low",
      "medium",
      "xhigh",
    ]);
    expect(
      conversation.selectThinking({ sessionId: manager.getSessionId(), level: "xhigh" }),
    ).toEqual({ level: "xhigh" });
    await conversation.prompt(manager.getSessionId(), "Fixture prompt");
    expect(errors).toEqual([]);
    expect(requestBody?.chat_template_kwargs).toEqual({
      enable_thinking: true,
      reasoning_effort: "xhigh",
    });
    expect(conversation.assistantText(manager.getSessionId()).text).toBe("answer");
  } finally {
    try {
      await conversation.close();
    } finally {
      fetch.mockRestore();
    }
  }
});
