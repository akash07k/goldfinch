import { afterEach, expect, it, spyOn } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type AgentSession, ProjectTrustStore } from "@earendil-works/pi-coding-agent";
import { validateQueueRecallResult } from "contracts";
import * as piSession from "../../pi/sessions/session";
import { cleanupFixtures, fixture, loadFaux } from "../../pi/test-fixture";
import { eventReader } from "../../test-support/streams";
import { waitFor } from "../../test-support/wait";
import { createHandler } from "./conversation-prompt-fixture";
import { transcriptMessages } from "../../../../web/src/transcript/data/transcript-messages";

afterEach(cleanupFixtures);

it("accepts a real Pi prompt before its fake-provider run settles", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  type Assistant = Extract<
    NonNullable<AgentSession["state"]["streamingMessage"]>,
    { role: "assistant" }
  >;
  const {
    fauxProvider,
    fauxAssistantMessage,
  }: {
    fauxProvider: (options: {
      tokensPerSecond: number;
      tokenSize: { min: number; max: number };
    }) => {
      provider: { streamSimple: AgentSession["agent"]["streamFunction"] };
      setResponses: (responses: Assistant[]) => void;
    };
    fauxAssistantMessage: (text: string) => Assistant;
  } = await import(
    import.meta.resolve(
      "@earendil-works/pi-ai",
      fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent")),
    )
  );
  const provider = fauxProvider({ tokensPerSecond: 100, tokenSize: { min: 1, max: 1 } });
  provider.setResponses([fauxAssistantMessage("Fixture response from the fake provider")]);
  const start = piSession.startPiSession;
  const spy = spyOn(piSession, "startPiSession").mockImplementation((options) =>
    start({
      ...options,
      bindings: (session) => {
        session.agent.streamFunction = provider.provider.streamSimple;
        return typeof options.bindings === "function"
          ? options.bindings(session)
          : options.bindings;
      },
    }),
  );
  const names: { id: string; name?: string }[] = [];
  const { handler, errors, post, feedback } = createHandler(root, (id, name) =>
    names.push({ id, name }),
  );
  try {
    expect((await post("open", { cwd })).status).toBe(202);
    const session = await waitFor(() => {
      const current = handler.conversation.snapshot().session;
      return current?.status === "ready" ? current : undefined;
    });
    expect(
      (await post("prompt", { sessionId: session.sessionId, text: "Hello from the composer" }))
        .status,
    ).toBe(202);
    expect(handler.conversation.snapshot().session?.idle).toBe(false);
    const entries = await waitFor(() => {
      const current = handler.conversation.snapshot().session;
      const text = JSON.stringify(current?.entries);
      return current?.idle && text.includes("Fixture response from the fake provider")
        ? text
        : undefined;
    });
    expect(entries).toContain("Hello from the composer");
    expect(feedback.filter((event) => event.kind === "submission")).toHaveLength(1);
    expect(feedback.filter((event) => event.kind === "completion")).toHaveLength(1);
    const completion = feedback.find((event) => event.kind === "completion");
    expect(completion?.foregroundMessage).toBe("Response finished.");
    expect(completion?.sessionLabel).toBe(handler.conversation.snapshot().session?.name);
    expect(feedback.every((event) => event.sessionId === session.sessionId)).toBe(true);
    expect(session.sessionFile).toBeTruthy();
    expect(
      (await post("rename", { cwd, sessionFile: session.sessionFile, name: "Renamed: session" }))
        .status,
    ).toBe(200);
    expect(names).toContainEqual({ id: session.sessionId, name: "Renamed: session" });
    expect(errors).toEqual([]);
  } finally {
    try {
      await handler.close();
    } finally {
      spy.mockRestore();
    }
  }
});

it("rejects a missing attachment before admitting an image-only prompt", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const { fauxProvider, fauxAssistantMessage } = await loadFaux();
  const provider = fauxProvider({ tokensPerSecond: 100, tokenSize: { min: 1, max: 1 } });
  provider.setResponses([fauxAssistantMessage("Image response")]);
  const original = piSession.startPiSession;
  let runtime: AgentSession | undefined;
  const spy = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
    const result = await original(options);
    if (result) {
      runtime = result.session;
      runtime.agent.streamFunction = provider.provider.streamSimple;
    }
    return result;
  });
  const { handler, post } = createHandler(root);
  try {
    expect((await post("open", { cwd })).status).toBe(202);
    const session = await waitFor(() => {
      const current = handler.conversation.snapshot().session;
      return current?.status === "ready" ? current : undefined;
    });
    const missing = join(cwd, "missing.txt");
    const rejected = await post("prompt", {
      sessionId: session.sessionId,
      text: "not sent",
      attachments: [{ type: "file", path: missing }],
    });
    expect(rejected.status).toBe(409);
    expect(JSON.stringify(await rejected.json())).toContain("missing.txt");
    expect(JSON.stringify(handler.conversation.snapshot().session?.entries)).not.toContain(
      "not sent",
    );

    const png =
      "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEUlEQVR4nGP4z8DwH4QZYAwAR8oH+WdZbrcAAAAASUVORK5CYII=";
    if (!runtime?.model) throw new Error("Missing model");
    const imagePath = join(cwd, "fixture.png");
    await writeFile(imagePath, Buffer.from(png, "base64"));
    runtime.settingsManager.applyOverrides({ images: { blockImages: true } });
    for (const attachment of [
      { type: "image", mimeType: "image/png", data: png },
      { type: "file", path: imagePath },
    ]) {
      const blocked = await post("prompt", {
        sessionId: session.sessionId,
        text: "keep this draft",
        attachments: [attachment],
      });
      expect(blocked.status).toBe(409);
      expect(JSON.stringify(await blocked.json())).toContain("Image attachments are blocked");
      expect(JSON.stringify(handler.conversation.snapshot().session?.entries)).not.toContain(
        "keep this draft",
      );
      expect(provider.state.callCount).toBe(0);
    }
    runtime.settingsManager.applyOverrides({ images: { blockImages: false } });
    const model = runtime.model;
    runtime.agent.state.model = { ...model, input: ["text"] };
    const unsupported = await post("prompt", {
      sessionId: session.sessionId,
      text: "",
      attachments: [{ type: "image", mimeType: "image/png", data: png }],
    });
    expect(unsupported.status).toBe(409);
    expect(JSON.stringify(await unsupported.json())).toContain("does not support image");
    runtime.agent.state.model = model;
    const accepted = await post("prompt", {
      sessionId: session.sessionId,
      text: "",
      attachments: [{ type: "image", mimeType: "image/png", data: png }],
    });
    expect(accepted.status).toBe(202);
    const entries = await waitFor(() => {
      const current = handler.conversation.snapshot().session;
      const text = JSON.stringify(current?.entries);
      return current?.idle && text.includes("Image response") ? text : undefined;
    });
    expect(entries).toContain('"type":"image"');
  } finally {
    await handler.close();
    spy.mockRestore();
  }
});

it("routes steering and follow-up through the prompt endpoint while Pi is streaming", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const commands: string[] = [];
  Reflect.set(globalThis, "__goldfinchQueueCommands", commands);
  await writeFile(
    join(cwd, ".pi", "extensions", "fixture.js"),
    `export default (pi) => {
      pi.registerCommand("fixture", {
        handler: async (args) => globalThis.__goldfinchQueueCommands.push(args),
      });
      pi.registerCommand("broken", {
        handler: async () => { throw new Error("Fixture command failure"); },
      });
    };`,
  );
  const { fauxProvider, fauxAssistantMessage } = await loadFaux();
  const provider = fauxProvider({ tokensPerSecond: 5, tokenSize: { min: 1, max: 1 } });
  provider.setResponses([
    fauxAssistantMessage("Long enough to keep the stream active. ".repeat(10)),
  ]);
  const original = piSession.startPiSession;
  let runtime: AgentSession | undefined;
  const spy = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
    const result = await original(options);
    if (result) {
      runtime = result.session;
      runtime.agent.streamFunction = provider.provider.streamSimple;
    }
    return result;
  });
  const { handler, errors, post } = createHandler(root);
  try {
    expect((await post("open", { cwd })).status).toBe(202);
    const session = await waitFor(() => {
      const current = handler.conversation.snapshot().session;
      return current?.status === "ready" ? current : undefined;
    });
    expect((await post("prompt", { sessionId: session.sessionId, text: "initial" })).status).toBe(
      202,
    );
    await waitFor(() => (runtime?.agent.state.isStreaming ? true : undefined));
    if (!runtime) throw new Error("Missing runtime");
    const updates: Array<{ steering: readonly string[]; followUp: readonly string[] }> = [];
    runtime.subscribe((event) => {
      if (event.type === "queue_update") updates.push(event);
    });
    expect((await post("prompt", { sessionId: session.sessionId, text: "steer" })).status).toBe(
      202,
    );
    expect(
      (await post("prompt", { sessionId: session.sessionId, text: "later", mode: "followUp" }))
        .status,
    ).toBe(202);
    expect(updates.some((update) => update.steering.includes("steer"))).toBe(true);
    expect(updates.some((update) => update.followUp.includes("later"))).toBe(true);
    expect(runtime.isStreaming).toBe(true);
    expect(
      (await post("prompt", { sessionId: session.sessionId, text: "/fixture first" })).status,
    ).toBe(202);
    expect(runtime.isStreaming).toBe(true);
    expect(
      (
        await post("prompt", {
          sessionId: session.sessionId,
          text: "/fixture second",
          mode: "followUp",
        })
      ).status,
    ).toBe(202);
    expect(commands).toEqual(["first", "second"]);
    const file = join(cwd, "attachment.txt");
    await writeFile(file, "attached file");
    expect(
      (
        await post("prompt", {
          sessionId: session.sessionId,
          text: "/fixture",
          attachments: [{ type: "file", path: file }],
        })
      ).status,
    ).toBe(202);
    expect(commands.at(-1)).toContain(file);
    const rejectedImage = await post("prompt", {
      sessionId: session.sessionId,
      text: "/fixture",
      attachments: [{ type: "image", mimeType: "image/png", data: "aGVsbG8=" }],
    });
    expect(rejectedImage.status).toBe(409);
    expect(JSON.stringify(await rejectedImage.json())).toContain("cannot receive image");
    expect(commands).toHaveLength(3);
    for (const mode of ["steer", "followUp"] as const) {
      const response = await post("prompt", {
        sessionId: session.sessionId,
        text: "/broken",
        mode,
      });
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({
        error: {
          code: "prompt-rejected",
          message: expect.stringContaining("Fixture command failure"),
        },
      });
    }
    expect(
      handler.conversation
        .snapshot()
        .session?.diagnostics.filter((diagnostic) =>
          diagnostic.message.includes("Fixture command failure"),
        ),
    ).toHaveLength(2);
    expect(
      updates.some((update) =>
        [...update.steering, ...update.followUp].some((text) => text.startsWith("/fixture")),
      ),
    ).toBe(false);
    expect(
      (
        await post("prompt", {
          sessionId: session.sessionId,
          text: "recover",
          mode: "followUp",
        })
      ).status,
    ).toBe(202);
    const recall = await post("recall", { sessionId: session.sessionId });
    expect(recall.status).toBe(200);
    const recalled = validateQueueRecallResult(await recall.json());
    const receipt = handler.conversation.snapshot().session?.recalls?.[0];
    expect(receipt?.followUp).toContain("recover");
    expect(runtime.isStreaming).toBe(true);
    if (!receipt) throw new Error("Missing recalled queue");
    expect(recalled.count).toBe(receipt.steering.length + receipt.followUp.length);
    expect((await post("recall/acknowledge", { sessionId: session.sessionId })).status).toBe(400);
    expect(
      (await post("recall/acknowledge", { sessionId: session.sessionId, id: receipt.id })).status,
    ).toBe(409);
    expect(
      await (
        await post("recall/claim", {
          sessionId: session.sessionId,
          id: receipt.id,
          review: false,
        })
      ).json(),
    ).toEqual({ status: "claimed" });
    expect(
      (await post("recall/acknowledge", { sessionId: session.sessionId, id: receipt.id })).status,
    ).toBe(200);
    expect(
      (await post("recall/acknowledge", { sessionId: session.sessionId, id: receipt.id })).status,
    ).toBe(200);
    expect(handler.conversation.snapshot().session?.recalls).toEqual([]);
    expect(await (await post("recall", { sessionId: session.sessionId })).json()).toEqual({
      ok: true,
      count: 0,
    });
    expect(
      (await post("prompt", { sessionId: session.sessionId, text: "bad", mode: "other" })).status,
    ).toBe(400);
    expect((await post("stop", { sessionId: session.sessionId })).status).toBe(200);
    expect(errors).toEqual([]);
  } finally {
    try {
      await handler.close();
    } finally {
      spy.mockRestore();
      Reflect.deleteProperty(globalThis, "__goldfinchQueueCommands");
    }
  }
});

it("reconnects to live Pi queues without replay and groups output at delivered user messages", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const { fauxProvider, fauxAssistantMessage } = await loadFaux();
  const provider = fauxProvider({ tokensPerSecond: 100, tokenSize: { min: 1, max: 1 } });
  const release = Promise.withResolvers<void>();
  provider.setResponses([
    async () => {
      await release.promise;
      return fauxAssistantMessage("First response long enough to queue the next two messages.");
    },
    fauxAssistantMessage("Steering response"),
    fauxAssistantMessage("Follow-up response"),
  ]);
  const original = piSession.startPiSession;
  let runtime: AgentSession | undefined;
  const start = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
    const result = await original(options);
    if (result) {
      runtime = result.session;
      runtime.agent.streamFunction = provider.provider.streamSimple;
    }
    return result;
  });
  const { handler, errors, post } = createHandler(root);
  try {
    expect((await post("open", { cwd })).status).toBe(202);
    const session = await waitFor(() => {
      const current = handler.conversation.snapshot().session;
      return current?.status === "ready" ? current : undefined;
    });
    const sessionId = session.sessionId;
    expect((await post("prompt", { sessionId, text: "initial" })).status).toBe(202);
    await waitFor(
      () => provider.state.callCount === 1 && runtime?.isStreaming,
      "the first response to start",
    );
    expect((await post("prompt", { sessionId, text: "steering" })).status).toBe(202);
    expect((await post("prompt", { sessionId, text: "later", mode: "followUp" })).status).toBe(202);
    const before = handler.conversation.snapshot().session!;
    expect(before.queues).toEqual({ steering: ["steering"], followUp: ["later"] });
    expect(JSON.stringify(before.entries)).not.toContain('"steering"');
    expect(JSON.stringify(before.entries)).not.toContain('"later"');

    const stream = (
      await handler.app.request("http://127.0.0.1:1234/api/events")
    ).body!.getReader();
    const decoder = new TextDecoder();
    await stream.read();
    const snapshot = await stream.read();
    if (!snapshot.value) throw new Error("Missing reconnect snapshot");
    const data = decoder
      .decode(snapshot.value)
      .split("\n")
      .find((line) => line.startsWith("data: "));
    if (!data) throw new Error("Missing reconnect event");
    const restored = JSON.parse(data.slice(6));
    expect(restored.session.queues).toEqual(before.queues);
    await stream.cancel();
    release.resolve();
    const completed = await waitFor(() => {
      const current = handler.conversation.snapshot().session;
      return current?.idle && current.entries.length >= 6 ? current : undefined;
    });
    const messages = transcriptMessages(completed);
    expect(messages.map((message) => message.role)).toEqual([
      "user",
      "assistant",
      "user",
      "assistant",
      "user",
      "assistant",
    ]);
    expect(
      messages.filter((message) => message.role === "user").map((message) => message.parts[0]),
    ).toEqual([
      expect.objectContaining({ text: "initial" }),
      expect.objectContaining({ text: "steering" }),
      expect.objectContaining({ text: "later" }),
    ]);
    expect(completed.queues).toEqual({ steering: [], followUp: [] });
    expect(errors).toEqual([]);
  } finally {
    release.resolve();
    try {
      await handler.close();
    } finally {
      start.mockRestore();
    }
  }
});

it("acknowledges a prompt only after preflight and rejects invalid or busy requests", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  await writeFile(
    join(cwd, ".pi", "extensions", "fixture.js"),
    `export default (pi) => pi.on("input", async (_event, ctx) => {
      await ctx.ui.input("Hold preflight");
      return { action: "handled" };
    });`,
  );
  const { handler, errors, post } = createHandler(root);
  try {
    expect((await post("open", { cwd })).status).toBe(202);
    const session = await waitFor(() => {
      const current = handler.conversation.snapshot().session;
      return current?.status === "ready" ? current : undefined;
    });
    expect((await post("prompt", { sessionId: session.sessionId, text: "" })).status).toBe(400);
    expect((await post("prompt", { sessionId: session.sessionId, text: "  " })).status).toBe(400);
    expect((await post("prompt", { sessionId: "stale", text: "hello" })).status).toBe(409);

    let completed = false;
    const pending = post("prompt", { sessionId: session.sessionId, text: "hello" }).then(
      (response) => {
        completed = true;
        return response;
      },
    );
    const request = await waitFor(() => handler.conversation.snapshot().session?.inputs[0]);
    expect(completed).toBe(false);
    expect((await post("prompt", { sessionId: session.sessionId, text: "second" })).status).toBe(
      409,
    );
    expect(
      (await post("input", { sessionId: session.sessionId, id: request.id, value: "continue" }))
        .status,
    ).toBe(200);
    const response = await pending;
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ ok: true });
    expect(errors).toEqual([]);
  } finally {
    await handler.close();
  }
});

it("reports an uncertain outcome when a prompt is stopped during preflight", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  await writeFile(
    join(cwd, ".pi", "extensions", "fixture.js"),
    `export default (pi) => pi.on("input", async (_event, ctx) => {
      await ctx.ui.input("Hold preflight");
      return { action: "handled" };
    });`,
  );
  const { handler, errors, post } = createHandler(root);
  try {
    expect((await post("open", { cwd })).status).toBe(202);
    const session = await waitFor(() => {
      const current = handler.conversation.snapshot().session;
      return current?.status === "ready" ? current : undefined;
    });
    const pending = post("prompt", { sessionId: session.sessionId, text: "keep me" });
    await waitFor(() => handler.conversation.snapshot().session?.inputs[0]);
    expect((await post("stop", { sessionId: session.sessionId })).status).toBe(200);
    const response = await pending;
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: {
        code: "prompt-rejected",
        message: "Stopped prompt may be in the conversation. Check before retrying.",
      },
    });
    expect(errors).toEqual([]);
  } finally {
    await handler.close();
  }
});

it("retains a post-acceptance failure in the reconnect snapshot", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  await writeFile(
    join(cwd, ".pi", "extensions", "fixture.js"),
    `export default (pi) => pi.on("input", async () => ({ action: "handled" }));`,
  );
  const start = piSession.startPiSession;
  const spy = spyOn(piSession, "startPiSession").mockImplementation((options) =>
    start({
      ...options,
      bindings: (session) => {
        const prompt = session.prompt.bind(session);
        spyOn(session, "prompt").mockImplementation(async (text, promptOptions) => {
          await prompt(text, promptOptions);
          throw new Error("Fixture accepted prompt failure");
        });
        return typeof options.bindings === "function"
          ? options.bindings(session)
          : options.bindings;
      },
    }),
  );
  const { handler, errors, post } = createHandler(root);
  try {
    expect((await post("open", { cwd })).status).toBe(202);
    const session = await waitFor(() => {
      const current = handler.conversation.snapshot().session;
      return current?.status === "ready" ? current : undefined;
    });
    expect((await post("prompt", { sessionId: session.sessionId, text: "hello" })).status).toBe(
      202,
    );
    await waitFor(() =>
      errors.find((error) => error.message === "Fixture accepted prompt failure"),
    );
    const reader = (
      await handler.app.request("http://127.0.0.1:1234/api/events")
    ).body!.getReader();
    const nextEvent = eventReader(reader);
    await nextEvent();
    expect(await nextEvent()).toContain("Fixture accepted prompt failure");
    await reader.cancel();
  } finally {
    try {
      await handler.close();
    } finally {
      spy.mockRestore();
    }
  }
});
