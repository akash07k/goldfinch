import { afterEach, expect, it, spyOn } from "bun:test";
import { rejects } from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as pi from "@earendil-works/pi-coding-agent";
import { ProjectTrustStore } from "@earendil-works/pi-coding-agent";
import { validateMcpSessionResult, type ConversationEvent } from "contracts";
import { createConversation } from "./conversation";
import * as piSession from "../sessions/session";
import { allowFixtureOrigin, cleanupFixtures, fixture, loadFaux } from "../test-fixture";

afterEach(cleanupFixtures);

it("runs codemode while an MCP namespace connects and waits for its requested tool", async () => {
  const { cwd, agentDir, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const initializeStarted = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const toolWaiting = Promise.withResolvers<void>();
  let calls = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (request.method !== "POST") return new Response(null, { status: 405 });
      const body = (await request.json()) as {
        id?: number;
        method: string;
        params?: { protocolVersion?: string; name?: string };
      };
      if (body.id === undefined) return new Response(null, { status: 202 });
      let result: unknown;
      if (body.method === "initialize") {
        initializeStarted.resolve();
        await release.promise;
        result = {
          protocolVersion: body.params?.protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: "fixture", version: "1" },
        };
      } else if (body.method === "tools/list") {
        result = {
          tools: [{ name: "ping", description: "Fixture tool", inputSchema: { type: "object" } }],
        };
      } else if (body.method === "tools/call" && body.params?.name === "ping") {
        calls++;
        result = { content: [{ type: "text", text: "fixture pong" }] };
      } else {
        return Response.json({
          jsonrpc: "2.0",
          id: body.id,
          error: { code: -32601, message: "Unsupported method" },
        });
      }
      return Response.json({ jsonrpc: "2.0", id: body.id, result });
    },
  });
  let prompt: Promise<unknown> | undefined;
  let conversation: ReturnType<typeof createConversation> | undefined;
  let restoreStart = () => {};
  try {
    allowFixtureOrigin(server.url);
    await writeFile(
      join(agentDir, "mcp.json"),
      JSON.stringify({ mcpServers: { fixture: { url: `${server.url.href}mcp` } } }),
    );
    const { fauxProvider, fauxAssistantMessage } = await loadFaux();
    const provider = fauxProvider();
    provider.setResponses([
      fauxAssistantMessage(
        [
          {
            type: "toolCall",
            id: "script",
            name: "codemode",
            arguments: { code: "return await tools.mcp__fixture__ping({});" },
          },
        ],
        { stopReason: "toolUse" },
      ),
      fauxAssistantMessage("Finished."),
    ]);
    const original = piSession.startPiSession;
    const start = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
      const result = await original(options);
      if (result) {
        result.session.agent.streamFunction = provider.provider.streamSimple;
        result.session.subscribe((event) => {
          if (event.type === "tool_execution_update" && event.toolName === "codemode") {
            const details = event.partialResult.details as {
              calls?: { name: string; status: string }[];
            };
            if (
              details.calls?.some(
                (call) => call.name === "mcp__fixture__ping" && call.status === "running",
              )
            )
              toolWaiting.resolve();
          }
        });
      }
      return result;
    });
    restoreStart = () => start.mockRestore();
    const errors: Error[] = [];
    conversation = createConversation(
      () => {},
      (error) => errors.push(error),
    );
    expect(await conversation.open(manager)).toBe(true);
    await initializeStarted.promise;
    prompt = conversation.prompt(manager.getSessionId(), "Call the fixture tool.");
    await Promise.race([
      toolWaiting.promise,
      prompt.then(() => {
        throw new Error("Prompt finished before codemode waited for the tool.");
      }),
    ]);
    expect(calls).toBe(0);
    release.resolve();
    await prompt;
    expect(calls).toBe(1);
    expect(manager.getEntries()).toContainEqual(
      expect.objectContaining({
        message: expect.objectContaining({
          role: "toolResult",
          toolName: "codemode",
          isError: false,
          content: expect.arrayContaining([
            expect.objectContaining({
              type: "text",
              text: expect.stringContaining("fixture pong"),
            }),
          ]),
        }),
      }),
    );
    expect(errors).toEqual([]);
  } finally {
    release.resolve();
    try {
      try {
        await prompt;
      } finally {
        await conversation?.close();
      }
    } finally {
      restoreStart();
      await server.stop(true);
    }
  }
});

it("runs Pi's non-terminal MCP status and reports unsupported server actions", async () => {
  const { cwd, agentDir, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  await writeFile(
    join(agentDir, "mcp.json"),
    JSON.stringify({
      mcpServers: {
        disabled: { url: "http://127.0.0.1:1/mcp", enabled: false },
      },
    }),
  );
  const events: ConversationEvent[] = [];
  const errors: Error[] = [];
  const conversation = createConversation(
    (event) => events.push(structuredClone(event)),
    (error) => errors.push(error),
  );
  try {
    expect(await conversation.open(manager)).toBe(true);
    const id = manager.getSessionId();
    expect(conversation.commands(id).commands).toContainEqual(
      expect.objectContaining({ name: "mcp", source: "extension" }),
    );
    await conversation.prompt(id, "/mcp");
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "conversation-notice",
        sessionId: id,
        message: expect.stringMatching(/disabled: disabled/),
      }),
    );
    const state = await conversation.mcpAction(id, "status");
    expect(state.notices).toContainEqual({
      level: "info",
      message: expect.stringMatching(/disabled: disabled/),
    });
    expect(state.tools).toEqual([]);
    expect((await conversation.mcpAction(id, "reconnect", "unknown")).notices).toContainEqual({
      level: "error",
      message: 'No MCP server named "unknown".',
    });
    expect(manager.getEntries().some((entry) => entry.type === "message")).toBe(false);
    for (const action of ["login", "logout", "reconnect"]) {
      const before = conversation.snapshot().session!.diagnostics.length;
      await conversation.prompt(id, `/mcp ${action} unknown`);
      expect(conversation.snapshot().session?.diagnostics.slice(before)).toContainEqual({
        type: "error",
        message: 'No MCP server named "unknown".',
      });
    }
    expect(errors).toEqual([]);
  } finally {
    await conversation.close();
  }
});

it("reconnects an isolated MCP server through Pi's non-terminal command", async () => {
  const { cwd, agentDir, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  let initializations = 0;
  let exposeTool = false;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (request.method !== "POST") return new Response(null, { status: 405 });
      const body = (await request.json()) as {
        id?: number;
        method: string;
        params?: { protocolVersion?: string };
      };
      if (body.id === undefined) return new Response(null, { status: 202 });
      let result: unknown;
      if (body.method === "initialize") {
        initializations++;
        result = {
          protocolVersion: body.params?.protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: "fixture", version: "1" },
        };
      } else if (body.method === "tools/list") {
        result = {
          tools: exposeTool
            ? [{ name: "ping", description: "Fixture tool", inputSchema: { type: "object" } }]
            : [],
        };
      } else {
        return Response.json({
          jsonrpc: "2.0",
          id: body.id,
          error: { code: -32601, message: "Unsupported method" },
        });
      }
      return Response.json({ jsonrpc: "2.0", id: body.id, result });
    },
  });
  const events: ConversationEvent[] = [];
  const conversation = createConversation(
    (event) => events.push(structuredClone(event)),
    () => {},
  );
  try {
    allowFixtureOrigin(server.url);
    await writeFile(
      join(agentDir, "mcp.json"),
      JSON.stringify({ mcpServers: { fixture: { url: `${server.url.href}mcp` } } }),
    );
    const credentials = join(agentDir, "mcp-auth.json");
    const key = `mcp__fixture|${server.url.href}mcp`;
    await writeFile(
      credentials,
      JSON.stringify({
        [key]: { tokens: { access_token: "fixture-token", token_type: "Bearer" } },
      }),
    );
    expect(await conversation.open(manager)).toBe(true);
    const id = manager.getSessionId();
    await conversation.prompt(id, "/mcp");
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "conversation-notice",
        sessionId: id,
        message: expect.stringMatching(/fixture: connected, 0 tools/),
      }),
    );
    await conversation.prompt(id, "/mcp reconnect fixture");
    expect(initializations).toBe(2);
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "conversation-notice",
        sessionId: id,
        message: expect.stringMatching(/Reconnected to MCP server "fixture"/),
      }),
    );
    exposeTool = true;
    const reconnected = await conversation.mcpAction(id, "reconnect", "fixture");
    expect(validateMcpSessionResult(reconnected)).toEqual(reconnected);
    expect(reconnected.notices).toContainEqual({
      level: "info",
      message: expect.stringMatching(/Reconnected to MCP server "fixture"/),
    });
    expect(reconnected.tools).toContainEqual(
      expect.objectContaining({
        name: expect.stringContaining("ping"),
        exposure: expect.any(String),
      }),
    );
    expect(initializations).toBe(3);
    await conversation.prompt(id, "/mcp logout fixture");
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "conversation-notice",
        sessionId: id,
        message: 'Signed out of MCP server "fixture".',
      }),
    );
    expect(JSON.parse(await readFile(credentials, "utf8"))).toEqual({});
  } finally {
    try {
      await conversation.close();
    } finally {
      await server.stop(true);
    }
  }
});

it("signs in to a loopback MCP server through Pi's non-terminal command", async () => {
  const { cwd, agentDir, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  let tokenRequests = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      const origin = url.origin;
      if (url.pathname.startsWith("/.well-known/oauth-protected-resource")) {
        return Response.json({ resource: `${origin}/mcp`, authorization_servers: [origin] });
      }
      if (url.pathname === "/.well-known/oauth-authorization-server") {
        return Response.json({
          issuer: origin,
          authorization_endpoint: `${origin}/authorize`,
          token_endpoint: `${origin}/token`,
          response_types_supported: ["code"],
          code_challenge_methods_supported: ["S256"],
          token_endpoint_auth_methods_supported: ["none"],
        });
      }
      if (url.pathname === "/token") {
        const body = new URLSearchParams(await request.text());
        if (body.get("grant_type") !== "authorization_code" || body.get("code") !== "fixture-code")
          return new Response("Invalid fixture token request", { status: 400 });
        tokenRequests++;
        return Response.json({ access_token: "fixture-token", token_type: "Bearer" });
      }
      if (url.pathname !== "/mcp") return new Response("Not found", { status: 404 });
      if (request.headers.get("authorization") !== "Bearer fixture-token") {
        return new Response(null, {
          status: 401,
          headers: {
            "www-authenticate": `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource"`,
          },
        });
      }
      if (request.method !== "POST") return new Response(null, { status: 405 });
      const body = (await request.json()) as {
        id?: number;
        method: string;
        params?: { protocolVersion?: string };
      };
      if (body.id === undefined) return new Response(null, { status: 202 });
      let result: unknown;
      if (body.method === "initialize") {
        result = {
          protocolVersion: body.params?.protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: "fixture", version: "1" },
        };
      } else if (body.method === "tools/list") {
        result = { tools: [] };
      } else {
        return Response.json({
          jsonrpc: "2.0",
          id: body.id,
          error: { code: -32601, message: "Unsupported method" },
        });
      }
      return Response.json({ jsonrpc: "2.0", id: body.id, result });
    },
  });
  let callbackRequest: Promise<Response> | undefined;
  let pauseCallback = false;
  const factory = pi.createMcpExtension;
  const browser = spyOn(pi, "createMcpExtension").mockImplementation(() =>
    factory({
      openUrl(value) {
        const authorization = new URL(value);
        if (authorization.origin !== server.url.origin) throw new Error("Non-fixture OAuth URL");
        if (pauseCallback) return;
        const redirect = new URL(authorization.searchParams.get("redirect_uri")!);
        if (redirect.hostname !== "127.0.0.1") throw new Error("Non-loopback OAuth callback");
        allowFixtureOrigin(redirect);
        redirect.searchParams.set("code", "fixture-code");
        redirect.searchParams.set("state", authorization.searchParams.get("state")!);
        callbackRequest = fetch(redirect);
      },
    }),
  );
  const events: ConversationEvent[] = [];
  let onPendingInput: (() => void) | undefined;
  const conversation = createConversation(
    (event) => {
      events.push(structuredClone(event));
      if (event.type === "conversation-state" && event.session?.inputs.length) onPendingInput?.();
    },
    () => {},
  );
  try {
    allowFixtureOrigin(server.url);
    await writeFile(
      join(agentDir, "mcp.json"),
      JSON.stringify({
        mcpServers: { fixture: { url: `${server.url.href}mcp`, oauth: { clientId: "fixture" } } },
      }),
    );
    expect(await conversation.open(manager)).toBe(true);
    expect(browser).toHaveBeenCalled();
    const id = manager.getSessionId();
    await conversation.prompt(id, "/mcp login fixture");
    expect(callbackRequest).toBeDefined();
    expect((await callbackRequest!).ok).toBe(true);
    expect(tokenRequests).toBe(1);
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "conversation-notice",
        sessionId: id,
        message: expect.stringMatching(/Signed in to MCP server "fixture"/),
      }),
    );
    const credentials = JSON.parse(
      await readFile(join(agentDir, "mcp-auth.json"), "utf8"),
    ) as Record<string, { tokens?: { access_token?: string } }>;
    expect(credentials[`mcp__fixture|${server.url.href}mcp`]?.tokens?.access_token).toBe(
      "fixture-token",
    );
    expect((await conversation.mcpAction(id, "logout", "fixture")).notices).toContainEqual({
      level: "info",
      message: 'Signed out of MCP server "fixture".',
    });
    callbackRequest = undefined;
    const before = events.length;
    const signIn = await conversation.mcpAction(id, "login", "fixture");
    expect(tokenRequests).toBe(2);
    expect(callbackRequest).toBeDefined();
    expect(signIn.notices).toContainEqual({
      level: "info",
      message: expect.stringMatching(/Signed in to MCP server "fixture"/),
    });
    expect(signIn.notices.every(({ message }) => !message.includes("/authorize"))).toBe(true);
    expect(events.slice(before)).toContainEqual(
      expect.objectContaining({
        type: "conversation-notice",
        message: "MCP sign-in is ready. Open the link in the input dialog.",
      }),
    );
    expect(
      events
        .slice(before)
        .filter((event) => event.type === "conversation-notice")
        .every((event) => !event.message.includes("/authorize")),
    ).toBe(true);
    expect(manager.getEntries().some((entry) => entry.type === "message")).toBe(false);
    await conversation.mcpAction(id, "logout", "fixture");
    pauseCallback = true;
    const waiting = new Promise<void>((resolve) => (onPendingInput = resolve));
    const pending = conversation.mcpAction(id, "login", "fixture");
    await waiting;
    const request = conversation.snapshot().session!.inputs[0]!;
    expect(request.method).toBe("input");
    if (request.method !== "input" || !request.mcpAuthorizationUrl)
      throw new Error("Missing MCP authorization link in pending input");
    const authorization = new URL(request.mcpAuthorizationUrl);
    expect(authorization.origin).toBe(server.url.origin);
    expect(authorization.pathname).toBe("/authorize");
    expect(conversation.snapshot().session!.inputs[0]).toEqual(request);
    await rejects(conversation.mcpAction(id, "status"), /current conversation activity/);
    const redirect = new URL(authorization.searchParams.get("redirect_uri")!);
    redirect.searchParams.set("code", "fixture-code");
    redirect.searchParams.set("state", authorization.searchParams.get("state")!);
    conversation.respond({ sessionId: id, id: request.id, value: redirect.href });
    expect((await pending).notices).toContainEqual({
      level: "info",
      message: expect.stringMatching(/Signed in to MCP server "fixture"/),
    });
    expect(tokenRequests).toBe(3);
    expect(conversation.snapshot().session?.inputs).toEqual([]);
    await conversation.mcpAction(id, "logout", "fixture");
    const waitingAgain = new Promise<void>((resolve) => (onPendingInput = resolve));
    const canceled = conversation.mcpAction(id, "login", "fixture");
    await waitingAgain;
    await conversation.close();
    expect(conversation.snapshot().session?.inputs).toEqual([]);
    expect((await canceled).notices).toContainEqual({
      level: "info",
      message: "Sign-in cancelled.",
    });
  } finally {
    try {
      await conversation.close();
    } finally {
      browser.mockRestore();
      await server.stop(true);
    }
  }
});

it("treats a cancelled MCP server picker as a result without notices", async () => {
  const { cwd, agentDir, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  await writeFile(
    join(agentDir, "mcp.json"),
    JSON.stringify({
      mcpServers: {
        first: { url: "http://127.0.0.1:1/mcp" },
        second: { url: "http://127.0.0.1:1/mcp" },
      },
    }),
  );
  const pickerShown = Promise.withResolvers<void>();
  const conversation = createConversation(
    (event) => {
      if (event.type === "conversation-state" && event.session?.inputs.length)
        pickerShown.resolve();
    },
    () => {},
  );
  try {
    expect(await conversation.open(manager)).toBe(true);
    const id = manager.getSessionId();
    const pending = conversation.mcpAction(id, "reconnect");
    await pickerShown.promise;
    const request = conversation.snapshot().session!.inputs[0]!;
    expect(request.method).toBe("select");
    conversation.respond({ sessionId: id, id: request.id, value: null });
    expect((await pending).notices).toEqual([]);
  } finally {
    await conversation.close();
  }
});

it("reports an unavailable built-in MCP command without prompting the model", async () => {
  const { cwd, agentDir, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  await writeFile(
    join(agentDir, "settings.json"),
    JSON.stringify({ extensions: ["-builtin:mcp"] }),
  );
  const conversation = createConversation(
    () => {},
    () => {},
  );
  try {
    expect(await conversation.open(manager)).toBe(true);
    await rejects(
      conversation.mcpAction(manager.getSessionId(), "status"),
      /built-in MCP integration is unavailable or replaced/,
    );
    expect(manager.getEntries().some((entry) => entry.type === "message")).toBe(false);
  } finally {
    await conversation.close();
  }
});
