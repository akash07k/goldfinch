import { afterEach, expect, it } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ProjectTrustStore, SessionManager } from "@earendil-works/pi-coding-agent";
import { defaultSettings } from "contracts";
import { saveSelection } from "../../pi/legacy-selection-test-fixture";
import { cleanupFixtures, fixture } from "../../pi/test-fixture";
import { createFoundationHandler } from "../foundation";

afterEach(cleanupFixtures);

function handler(dataRoot: string) {
  const unused = async () => {
    throw new Error("Unexpected settings action");
  };
  return createFoundationHandler(
    () => ({ type: "foundation-state", appVersion: "1", settings: defaultSettings }),
    () => "http://127.0.0.1:1234",
    (error) => {
      throw error;
    },
    unused,
    dataRoot,
    unused,
    unused,
    unused,
    unused,
  );
}

it.each([undefined, "old draft", 42])(
  "ignores legacy selection and draft data (%s)",
  async (draft) => {
    const { root, cwd } = await fixture();
    const selection = {
      cwd,
      sessionFile: join(root, "missing.jsonl"),
      persistence: "uncertain" as const,
    };
    const selectionPath = join(root, "conversation.json");
    const recoveryPath = join(root, "deletion-recovery.json");
    const storedSelection = JSON.stringify(
      draft === undefined ? selection : { ...selection, draft },
    );

    await writeFile(selectionPath, storedSelection);
    await writeFile(recoveryPath, "invalid legacy recovery");
    const app = handler(root);
    try {
      const response = await app.app.request("http://127.0.0.1:1234/api/conversation/selection");
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ selection: null });
      expect(await readFile(selectionPath, "utf8")).toBe(storedSelection);
      expect(await readFile(recoveryPath, "utf8")).toBe("invalid legacy recovery");
    } finally {
      await app.close();
    }
  },
);

it.each([true, false])(
  "opens valid history despite a legacy recovery record when already selected is %s",
  async (selected) => {
    const { root, cwd, agentDir } = await fixture();
    new ProjectTrustStore(agentDir).set(cwd, true);
    const manager = SessionManager.create(cwd, join(root, "history"));
    manager.appendMessage({ role: "user", content: "History", timestamp: 1 });
    const sessionFile = manager.getSessionFile()!;
    if (selected)
      await saveSelection(root, { cwd, sessionFile, persistence: "persisted", draft: "" });
    const recoveryPath = join(root, "deletion-recovery.json");
    await writeFile(recoveryPath, "invalid legacy recovery");
    const app = handler(root);
    try {
      const response = await app.app.request("http://127.0.0.1:1234/api/conversation/open", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ cwd, sessionFile }),
      });
      expect(response.status).toBe(202);
      expect(await response.json()).toEqual({ sessionId: manager.getSessionId() });
      expect(await readFile(recoveryPath, "utf8")).toBe("invalid legacy recovery");
    } finally {
      await app.close();
    }
    expect(await readFile(recoveryPath, "utf8")).toBe("invalid legacy recovery");
  },
);
