import { afterEach, describe, expect, it } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  ProjectTrustStore,
  SessionManager,
  type ExtensionUIContext,
} from "@earendil-works/pi-coding-agent";
import { validateConversationEvent, type ConversationEvent } from "contracts";
import { createConversation } from "../conversation/conversation";
import { createExtensionText, createExtensionUI } from "./extension-ui";
import { createInputRequests } from "./input";
import { cleanupFixtures, fixture } from "../test-fixture";

afterEach(cleanupFixtures);

describe("Pi extension UI", () => {
  it("bridges supported dialogs and returns Pi's cancellation values", async () => {
    const requests = createInputRequests("session-1", () => {});
    const ui = createExtensionUI(
      requests,
      () => {},
      () => {},
      () => {
        throw new Error("Unexpected theme access");
      },
      () => {},
      createExtensionText(() => {}),
    );

    const select = ui.select("Select", ["one", "two"]);
    requests.respond("session-1", requests.pending()[0]!.id, "two");
    expect(await select).toBe("two");

    const confirm = ui.confirm("Confirm", "Continue?");
    requests.respond("session-1", requests.pending()[0]!.id, null);
    expect(await confirm).toBe(false);

    const input = ui.input("Input", "placeholder");
    expect(requests.pending()[0]).toMatchObject({ method: "input", placeholder: "placeholder" });
    requests.respond("session-1", requests.pending()[0]!.id, "text");
    expect(await input).toBe("text");

    const emptyInput = ui.input("Input");
    requests.respond("session-1", requests.pending()[0]!.id, "");
    expect(await emptyInput).toBe("");

    const editor = ui.editor("Editor", "initial");
    expect(requests.pending()[0]).toMatchObject({ method: "editor", prefill: "initial" });
    requests.respond("session-1", requests.pending()[0]!.id, null);
    expect(await editor).toBeUndefined();
  });

  it("removes terminal codes from dialog text and returns the extension's own option", async () => {
    const requests = createInputRequests("session-1", () => {});
    const notices: string[] = [];
    const ui = createExtensionUI(
      requests,
      (message) => notices.push(message),
      () => {},
      () => {
        throw new Error("Unexpected theme access");
      },
      () => {},
      createExtensionText(() => {}),
    );
    const colored = (text: string) => `\u001b[31m${text}\u001b[0m`;
    const select = ui.select(colored("Select"), [colored("one"), colored("two")]);
    expect(requests.pending()[0]).toMatchObject({ title: "Select", options: ["one", "two"] });
    requests.respond("session-1", requests.pending()[0]!.id, "two");
    expect(await select).toBe(colored("two"));
    const confirm = ui.confirm(colored("Confirm"), colored("Continue?"));
    expect(requests.pending()[0]).toMatchObject({ title: "Confirm", message: "Continue?" });
    requests.respond("session-1", requests.pending()[0]!.id, null);
    expect(await confirm).toBe(false);
    ui.notify(colored("Done"), "info");
    expect(notices).toEqual(["Done"]);
  });

  it("keeps MCP authorization links only in the corresponding pending input", async () => {
    const requests = createInputRequests("session-1", () => {});
    const notices: Array<{ message: string; level: string }> = [];
    const ui = createExtensionUI(
      requests,
      (message, level) => notices.push({ message, level }),
      () => {},
      () => {
        throw new Error("Unexpected theme access");
      },
      () => {},
      createExtensionText(() => {}),
    );
    const url = "https://example.test/authorize?code=fixture";
    ui.notify(`Sign in to MCP server "fixture" in your browser:\n${url}`, "info");
    const answer = ui.input('Waiting for sign-in to "fixture".');
    expect(requests.pending()[0]).toMatchObject({ method: "input", mcpAuthorizationUrl: url });
    expect(notices).toEqual([
      { message: "MCP sign-in is ready. Open the link in the input dialog.", level: "info" },
    ]);
    requests.respond("session-1", requests.pending()[0]!.id, null);
    expect(await answer).toBeUndefined();
    expect(requests.pending()).toEqual([]);
    ui.notify('Sign in to MCP server "fixture" in your browser:\njavascript:alert(1)', "info");
    const invalid = ui.input('Waiting for sign-in to "fixture".');
    expect(requests.pending()[0]).not.toHaveProperty("mcpAuthorizationUrl");
    expect(notices.at(-1)).toEqual({
      message: "Pi returned an invalid MCP sign-in URL.",
      level: "error",
    });
    requests.respond("session-1", requests.pending()[0]!.id, null);
    await invalid;
  });

  it("lets a Pi extension use theme formatting during session startup", async () => {
    const { cwd, agentDir, manager } = await fixture();
    new ProjectTrustStore(agentDir).set(cwd, true);
    await writeFile(
      join(cwd, ".pi", "extensions", "fixture.js"),
      `export default (pi) => pi.on("session_start", (_event, ctx) => {
        ctx.ui.notify(ctx.ui.theme.fg("accent", "formatted"));
      });`,
    );
    const themeKey = Symbol.for("@earendil-works/pi-coding-agent:theme");
    const oldThemeKey = Symbol.for("@mariozechner/pi-coding-agent:theme");
    const originalTheme = Reflect.get(globalThis, themeKey);
    const originalOldTheme = Reflect.get(globalThis, oldThemeKey);
    Reflect.deleteProperty(globalThis, themeKey);
    Reflect.deleteProperty(globalThis, oldThemeKey);
    const events: ConversationEvent[] = [];
    const conversation = createConversation(
      (event) => events.push(structuredClone(event)),
      () => {},
    );
    try {
      expect(await conversation.open(manager)).toBe(true);
      expect(
        events.some(
          (event) => event.type === "conversation-notice" && event.message.includes("formatted"),
        ),
      ).toBe(true);
      expect(conversation.snapshot().session?.diagnostics).toEqual([]);
    } finally {
      try {
        await conversation.close();
      } finally {
        if (originalTheme === undefined) Reflect.deleteProperty(globalThis, themeKey);
        else Reflect.set(globalThis, themeKey, originalTheme);
        if (originalOldTheme === undefined) Reflect.deleteProperty(globalThis, oldThemeKey);
        else Reflect.set(globalThis, oldThemeKey, originalOldTheme);
      }
    }
  });

  it("retains error notices for their live session while other notices remain transient", async () => {
    const { cwd, agentDir, manager } = await fixture();
    new ProjectTrustStore(agentDir).set(cwd, true);
    await writeFile(
      join(cwd, ".pi", "extensions", "fixture.js"),
      `export default (pi) => pi.on("session_start", (_event, ctx) => {
        (globalThis.goldfinchNoticeFixtures ??= []).push((message, level) => ctx.ui.notify(message, level));
      });`,
    );
    const events: ConversationEvent[] = [];
    const conversation = createConversation(
      (event) => events.push(structuredClone(event)),
      () => {},
    );
    try {
      expect(await conversation.open(manager)).toBe(true);
      const callbacks = Reflect.get(globalThis, "goldfinchNoticeFixtures") as Array<
        (message: string, level: "info" | "error") => void
      >;
      callbacks[0]!("Brief notice", "info");
      callbacks[0]!("Foreground error", "error");
      expect(conversation.snapshot().session?.diagnostics).toContainEqual({
        type: "error",
        message: "Foreground error",
      });
      expect(events.filter((event) => event.type === "conversation-notice")).toEqual([
        {
          type: "conversation-notice",
          sessionId: manager.getSessionId(),
          message: "Brief notice",
          level: "info",
        },
      ]);

      expect(await conversation.open(SessionManager.inMemory(cwd))).toBe(true);
      callbacks[0]!("Background error", "error");
      const state = conversation.snapshot();
      expect(state.session?.diagnostics).toEqual([]);
      expect(state.background).toContainEqual(
        expect.objectContaining({
          sessionId: manager.getSessionId(),
          cwd,
          diagnostics: [
            { type: "error", message: "Foreground error" },
            { type: "error", message: "Background error" },
          ],
        }),
      );
      expect(events.at(-1)).toEqual(state);
      expect(await conversation.open(manager)).toBe(true);
      expect(conversation.snapshot().session?.diagnostics).toHaveLength(2);
    } finally {
      try {
        await conversation.close();
      } finally {
        Reflect.deleteProperty(globalThis, "goldfinchNoticeFixtures");
      }
    }
  });

  it("keeps extension text with its session, replaces and clears keyed values, and resets on reload", async () => {
    const { cwd, agentDir, manager } = await fixture();
    new ProjectTrustStore(agentDir).set(cwd, true);
    await writeFile(
      join(cwd, ".pi", "extensions", "fixture.js"),
      `export default (pi) => pi.on("session_start", (event, ctx) => {
        (globalThis.goldfinchTextFixtures ??= []).push(ctx.ui);
        if (event.reason === "reload") ctx.ui.setStatus("new", "after reload");
      });`,
    );
    const events: ConversationEvent[] = [];
    const conversation = createConversation(
      (event) => events.push(structuredClone(event)),
      () => {},
    );
    try {
      expect(await conversation.open(manager)).toBe(true);
      const callbacks = Reflect.get(globalThis, "goldfinchTextFixtures") as ExtensionUIContext[];
      const first = callbacks[0]!;
      first.setTitle("\u001b[31mFirst title\u001b[0m");
      expect(conversation.snapshot().session?.extensionUI?.title).toBe("First title");
      first.setTitle("");
      expect(conversation.snapshot().session?.extensionUI).toBeUndefined();
      first.setTitle("First title");
      first.setStatus("one", "\u001b[31mfirst\u001b[0m");
      expect(conversation.snapshot().session?.extensionUI?.statuses).toEqual([
        { key: "one", text: "first" },
      ]);
      first.setStatus("one", "replacement");
      first.setStatus("two", "second");
      first.setWorkingMessage("Working now");
      first.setWidget("widget", ["one", "two"]);
      first.setWidget("widget", ["moved"], { placement: "belowEditor" });
      expect(conversation.snapshot().session?.extensionUI).toEqual({
        statuses: [
          { key: "one", text: "replacement" },
          { key: "two", text: "second" },
        ],
        workingMessage: "Working now",
        title: "First title",
        widgets: [{ key: "widget", lines: ["moved"], placement: "belowEditor" }],
      });
      expect(
        validateConversationEvent(JSON.parse(JSON.stringify(conversation.snapshot()))),
      ).toBeDefined();

      expect(await conversation.open(SessionManager.inMemory(cwd))).toBe(true);
      expect(conversation.snapshot().session?.extensionUI).toBeUndefined();
      first.setTitle("Background title");
      first.setStatus("one", "background");
      first.setStatus("two", undefined);
      first.setWorkingMessage();
      first.setWidget("widget", undefined);
      callbacks[1]!.setStatus("other", "other session");
      expect(conversation.snapshot().session?.extensionUI?.statuses).toEqual([
        { key: "other", text: "other session" },
      ]);
      expect(await conversation.open(manager)).toBe(true);
      expect(conversation.snapshot().session?.extensionUI).toEqual({
        statuses: [{ key: "one", text: "background" }],
        title: "Background title",
        widgets: [],
      });

      first.setWidget("widget", ["old"]);
      first.setWidget("widget", () => {
        throw new Error("Terminal factory must not run");
      });
      expect(conversation.snapshot().session?.extensionUI?.widgets).toEqual([]);
      expect(conversation.snapshot().session?.diagnostics).toContainEqual({
        type: "warning",
        message: "Extension UI setWidget is not supported in Goldfinch.",
      });
      await conversation.reload(manager.getSessionId());
      expect(conversation.snapshot().session?.extensionUI).toEqual({
        statuses: [{ key: "new", text: "after reload" }],
        widgets: [],
      });
      expect(events.at(-1)).toEqual(conversation.snapshot());
    } finally {
      try {
        await conversation.close();
      } finally {
        Reflect.deleteProperty(globalThis, "goldfinchTextFixtures");
      }
    }
  });

  it("reports each unsupported method once without suppressing unrelated errors", async () => {
    const { cwd, agentDir, manager } = await fixture();
    new ProjectTrustStore(agentDir).set(cwd, true);
    await writeFile(
      join(cwd, ".pi", "extensions", "fixture.js"),
      `export default (pi) => pi.on("session_start", (_event, ctx) => {
        ctx.ui.setFooter(() => ({}));
        ctx.ui.setFooter(() => ({}));
        ctx.ui.setWidget("one", () => ({}));
        ctx.ui.setWidget("two", () => ({}));
        throw new Error("Unrelated extension failure");
      });`,
    );
    const events: ConversationEvent[] = [];
    const conversation = createConversation(
      (event) => events.push(structuredClone(event)),
      () => {},
    );
    try {
      expect(await conversation.open(manager)).toBe(true);
      const diagnostics = conversation.snapshot().session?.diagnostics ?? [];
      expect(diagnostics.filter(({ message }) => message.includes("setFooter"))).toHaveLength(1);
      expect(diagnostics.filter(({ message }) => message.includes("setWidget"))).toHaveLength(1);
      expect(
        diagnostics.some(({ message }) => message.includes("Unrelated extension failure")),
      ).toBe(true);
      const warningSnapshots = events.flatMap((event) => {
        if (event.type !== "conversation-state" || !event.session) return [];
        const diagnostics = event.session.diagnostics;
        if (!diagnostics.some(({ type }) => type === "warning")) return [];
        if (diagnostics.some(({ type }) => type === "error")) return [];
        return [diagnostics.map(({ message }) => message)];
      });

      expect(warningSnapshots.map((diagnostics) => diagnostics.length)).toEqual([1, 2]);
    } finally {
      await conversation.close();
    }
    const next = createConversation(
      () => {},
      () => {},
    );
    try {
      expect(await next.open(SessionManager.inMemory(cwd))).toBe(true);
      expect(
        next.snapshot().session?.diagnostics.filter(({ message }) => message.includes("setFooter")),
      ).toHaveLength(1);
    } finally {
      await next.close();
    }
  });

  it("warns once for an unsupported method and lets the extension continue", async () => {
    const { cwd, agentDir, manager } = await fixture();
    new ProjectTrustStore(agentDir).set(cwd, true);
    await writeFile(
      join(cwd, ".pi", "extensions", "fixture.js"),
      `export default (pi) => pi.on("session_start", (_event, ctx) => {
        for (let i = 0; i < 2; i++) ctx.ui.getEditorText();
        ctx.ui.setStatus("fixture", "continued");
      });`,
    );
    const conversation = createConversation(
      () => {},
      () => {},
    );
    try {
      expect(await conversation.open(manager)).toBe(true);
      const session = conversation.snapshot().session;
      expect(session?.extensionUI?.statuses).toEqual([{ key: "fixture", text: "continued" }]);
      expect(
        session?.diagnostics.filter(({ message }) => message.includes("getEditorText")),
      ).toHaveLength(1);
    } finally {
      await conversation.close();
    }
  });

  it("forwards notifications and explicitly reports unsupported terminal interactions", async () => {
    const messages: string[] = [];
    const unsupported: string[] = [];
    const ui = createExtensionUI(
      createInputRequests("session-1", () => {}),
      (message, level) => messages.push(`${level}: ${message}`),
      (method) => unsupported.push(method),
      () => {
        throw new Error("Unexpected theme access");
      },
      () => {},
      createExtensionText(() => {}),
    );
    ui.notify("Heads up", "warning");
    ui.setFooter(() => {
      throw new Error("not called");
    });
    expect(messages).toEqual(["warning: Heads up"]);
    expect(unsupported).toEqual(["setFooter"]);
    expect(
      await ui.custom(() => {
        throw new Error("not called");
      }),
    ).toBeUndefined();
    ui.onTerminalInput(() => undefined)();
    expect(ui.getEditorText()).toBe("");
    expect(ui.getEditorComponent()).toBeUndefined();
    expect(ui.getAllThemes()).toEqual([]);
    expect(ui.getTheme("dark")).toBeUndefined();
    expect(ui.getToolsExpanded()).toBe(false);
    expect(unsupported.slice(1)).toEqual([
      "custom",
      "onTerminalInput",
      "getEditorText",
      "getEditorComponent",
      "getAllThemes",
      "getTheme",
      "getToolsExpanded",
    ]);
  });
});
