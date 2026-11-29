import { expect, it, vi } from "vite-plus/test";
import {
  loadCommandArguments,
  loadSessionCommands,
  loadSessionPaths,
} from "../../conversation/conversation";
import { loadCompletion } from "./composer-completion-source";

vi.mock("../../conversation/conversation", () => ({
  loadCommandArguments: vi.fn(),
  loadSessionCommands: vi.fn(),
  loadSessionPaths: vi.fn(),
}));

it("keeps path suggestions alongside per-entry warnings", async () => {
  vi.mocked(loadSessionPaths).mockResolvedValueOnce({
    items: [{ path: "match-good.txt", directory: false }],
    warnings: ["Cannot inspect match-broken"],
  });
  expect(
    await loadCompletion("session", {
      kind: "path",
      start: 0,
      end: 6,
      prefix: "match",
      quoted: false,
    }),
  ).toEqual({
    items: [{ value: "match-good.txt", label: "match-good.txt", directory: false }],
    warnings: ["Cannot inspect match-broken"],
  });
});

it("filters discovered commands, including bare skill names", async () => {
  vi.mocked(loadSessionCommands).mockResolvedValueOnce({
    sessionId: "session",
    commands: [
      { name: "skill:fixture", source: "skill", description: "A skill" },
      { name: "tree", source: "builtin" },
    ],
  });
  expect(
    (await loadCompletion("session", { kind: "command", start: 0, end: 3, prefix: "fx" })).items,
  ).toEqual([
    {
      value: "skill:fixture",
      label: "/skill:fixture",
      accessibleLabel: "fixture, skill — A skill",
      description: "A skill",
    },
  ]);
});

it("orders eligible commands by Pi's fuzzy ranking and skill-name preference", async () => {
  vi.mocked(loadSessionCommands).mockResolvedValue({
    sessionId: "session",
    commands: [
      { name: "skill:other", source: "skill" },
      { name: "remote-model", source: "extension" },
      { name: "model", source: "builtin" },
      { name: "skill:model-helper", source: "skill" },
    ],
  });
  const context = { kind: "command" as const, start: 0, end: 4, prefix: "mod" };
  expect((await loadCompletion("session", context)).items.map((item) => item.value)).toEqual([
    "model",
    "skill:model-helper",
    "remote-model",
  ]);
  expect(
    (await loadCompletion("session", { ...context, prefix: "skill:m" })).items.map(
      (item) => item.value,
    ),
  ).toEqual(["skill:model-helper"]);
  expect(
    (await loadCompletion("session", { ...context, prefix: "s" })).items.map((item) => item.value),
  ).toEqual(["skill:other", "skill:model-helper"]);
});

it("requests extension arguments and propagates completion failures", async () => {
  vi.mocked(loadSessionCommands).mockResolvedValue({
    sessionId: "session",
    commands: [{ name: "fixture", source: "extension" }],
  });
  vi.mocked(loadCommandArguments).mockResolvedValueOnce([{ value: "choice", label: "Choice" }]);
  const context = {
    kind: "arguments" as const,
    start: 9,
    end: 11,
    command: "fixture",
    prefix: "ch",
  };
  expect((await loadCompletion("session", context)).items).toEqual([
    { value: "choice", label: "Choice" },
  ]);
  expect(loadCommandArguments).toHaveBeenCalledWith({
    sessionId: "session",
    command: "fixture",
    prefix: "ch",
  });
  vi.mocked(loadSessionPaths).mockRejectedValueOnce(new Error("Cannot read directory"));
  await expect(
    loadCompletion("session", { kind: "path", start: 0, end: 1, prefix: "", quoted: false }),
  ).rejects.toThrow("Cannot read directory");
});
