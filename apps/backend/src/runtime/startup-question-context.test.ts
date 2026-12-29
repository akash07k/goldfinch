import { expect, it } from "bun:test";
import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { reset } from "@logtape/logtape";
import { eventUntil } from "../test-support/streams";
import { testTempRoot } from "../test-support/temp";
import { startBackendRuntime } from "./startup";

it("shares and persists the question context preference", async () => {
  const root = await mkdtemp(join(testTempRoot(), "goldfinch-context-settings-"));
  const runDirectory = join(root, "logs");
  await mkdir(runDirectory);
  const start = {
    type: "start" as const,
    dataRoot: join(root, "data"),
    runDirectory,
    runId: "test-run",
    soundsDirectory: join(root, "sounds"),
    appVersion: "0.1.0",
  };
  const runtime = await startBackendRuntime(
    start,
    new AbortController().signal,
    () => {},
    async () => {},
  );
  try {
    const post = (body: unknown) =>
      fetch(`${runtime.endpoint}/api/settings/composer`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: runtime.endpoint },
        body: JSON.stringify(body),
      });
    expect((await post({ sendKey: "ctrl-enter", questionContextExpanded: "no" })).status).toBe(400);
    expect((await post({ sendKey: "ctrl-enter" })).status).toBe(200);
    const firstReader = (await fetch(`${runtime.endpoint}/api/events`)).body!.getReader();
    const secondReader = (await fetch(`${runtime.endpoint}/api/events`)).body!.getReader();
    await Promise.all([
      eventUntil(firstReader, '"sendKey":"ctrl-enter"'),
      eventUntil(secondReader, '"sendKey":"ctrl-enter"'),
    ]);
    expect((await post({ sendKey: "ctrl-enter", questionContextExpanded: false })).status).toBe(
      200,
    );
    await Promise.all([
      eventUntil(firstReader, '"questionContextExpanded":false'),
      eventUntil(secondReader, '"questionContextExpanded":false'),
    ]);
    await Promise.all([firstReader.cancel(), secondReader.cancel()]);
    expect((await post({ sendKey: "enter" })).status).toBe(200);
    expect(
      Bun.TOML.parse(await readFile(join(start.dataRoot, "settings.toml"), "utf8")),
    ).toMatchObject({
      composer: { sendKey: "enter", questionContextExpanded: false },
    });
  } finally {
    await runtime.close();
    await reset();
    await rm(root, { recursive: true });
  }
});
