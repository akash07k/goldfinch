import { afterEach, expect, it } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ProjectTrustStore, SessionManager } from "@earendil-works/pi-coding-agent";
import { defaultSettings, validateProviderSetupState, validateSelectionResponse } from "contracts";
import { cleanupFixtures, fixture } from "../../pi/test-fixture";
import { createFoundationHandler } from "../foundation";

afterEach(cleanupFixtures);

it.each(["unsent", "persisted"] as const)(
  "retries a no-model %s session after provider setup without sending a message",
  async (kind) => {
    const { root, cwd, agentDir } = await fixture(false);
    new ProjectTrustStore(agentDir).set(cwd, false);
    const existing =
      kind === "persisted" ? SessionManager.create(cwd, join(root, "history")) : undefined;
    existing?.appendMessage({ role: "user", content: "Existing history", timestamp: Date.now() });
    const unused = async () => {
      throw new Error("Unexpected settings action");
    };
    const reported = Promise.withResolvers<Error>();
    const handler = createFoundationHandler(
      () => ({ type: "foundation-state", appVersion: "1", settings: defaultSettings }),
      () => "http://127.0.0.1:1234",
      (error) => reported.resolve(error),
      unused,
      root,
      unused,
      unused,
      unused,
      unused,
    );
    const post = (path: string, value: unknown) =>
      handler.app.request(`http://127.0.0.1:1234/api/${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(value),
      });
    async function waitForSession(status: "failed" | "ready") {
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        const session = handler.conversation.snapshot().session;
        if (session?.status === status) return session;
        await Bun.sleep(5);
      }
      throw new Error(`Timed out waiting for ${status} session`);
    }
    async function providerState() {
      const response = await handler.app.request("http://127.0.0.1:1234/api/providers");
      expect(response.status).toBe(200);
      return validateProviderSetupState(await response.json());
    }
    async function waitForProvider(
      predicate: (state: Awaited<ReturnType<typeof providerState>>) => boolean,
    ) {
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        const state = await providerState();
        if (predicate(state)) return state;
        await Bun.sleep(5);
      }
      throw new Error("Timed out waiting for provider setup");
    }
    try {
      expect(
        (await post("conversation/open", { cwd, sessionFile: existing?.getSessionFile() })).status,
      ).toBe(202);
      const failed = await waitForSession("failed");
      const message = failed.diagnostics.find((item) =>
        item.message.includes("No Pi model is available."),
      )?.message;
      expect(message).toContain("Open provider setup");
      expect(message).not.toContain("\\\\?\\");
      expect((await reported.promise).message).toContain("No Pi model is available.");
      const selection = validateSelectionResponse(
        await (
          await handler.app.request("http://127.0.0.1:1234/api/conversation/selection")
        ).json(),
      ).selection;
      if (!selection) throw new Error("Missing failed conversation selection.");
      if (existing) {
        const original = await readFile(selection.sessionFile);
        SessionManager.open(selection.sessionFile, undefined, cwd).appendSessionInfo(
          "External edit",
        );
        const changed = await readFile(selection.sessionFile);
        expect(
          (await post("conversation/open", { cwd, sessionFile: selection.sessionFile })).status,
        ).toBe(422);
        expect(await readFile(selection.sessionFile)).toEqual(changed);
        expect(handler.conversation.snapshot().session?.status).toBe("failed");
        await writeFile(selection.sessionFile, original);
      }
      expect(
        (await post("providers", { type: "login", provider: "anthropic", method: "api_key" }))
          .status,
      ).toBe(200);
      const pending = await waitForProvider((state) => Boolean(state.flow?.prompt));
      if (!pending.flow?.prompt) throw new Error("Missing provider prompt.");
      expect(
        (
          await post("providers", {
            type: "respond",
            id: pending.flow.id,
            promptId: pending.flow.prompt.id,
            value: "fixture-key",
          })
        ).status,
      ).toBe(200);
      await waitForProvider((state) => state.flow?.status === "complete");
      expect(handler.conversation.snapshot().session?.status).toBe("failed");

      expect(
        (await post("conversation/open", { cwd, sessionFile: selection.sessionFile })).status,
      ).toBe(202);
      const ready = await waitForSession("ready");
      expect(ready.sessionId).toBe(failed.sessionId);
      const saved = validateSelectionResponse(
        await (
          await handler.app.request("http://127.0.0.1:1234/api/conversation/selection")
        ).json(),
      ).selection;
      expect(saved?.draft).toBe("");
      expect(
        ready.entries.filter(
          ({ entry }) =>
            typeof entry === "object" &&
            entry !== null &&
            "type" in entry &&
            entry.type === "message",
        ).length,
      ).toBe(existing ? 1 : 0);
    } finally {
      await handler.close();
    }
  },
);
