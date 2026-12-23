import { Type, type Static } from "typebox";
import { Value } from "../schema-value.js";

const historyFilter = Type.Union([
  Type.Literal("default"),
  Type.Literal("no-tools"),
  Type.Literal("user-only"),
  Type.Literal("labeled-only"),
  Type.Literal("all"),
]);

export const sessionHistorySchema = Type.Object(
  {
    sessionId: Type.String({ minLength: 1 }),
    leafId: Type.Union([Type.String({ minLength: 1 }), Type.Null()]),
    latestUserMessageId: Type.Union([Type.String({ minLength: 1 }), Type.Null()]),
    treeFilterMode: Type.Optional(historyFilter),
    entries: Type.Array(
      Type.Object(
        {
          id: Type.String({ minLength: 1 }),
          parentId: Type.Union([Type.String({ minLength: 1 }), Type.Null()]),
          label: Type.String({ minLength: 1 }),
          restoresText: Type.Boolean(),
          forkable: Type.Optional(Type.Boolean()),
          searchText: Type.String(),
          filters: Type.Array(historyFilter),
          bookmark: Type.Optional(Type.String()),
          bookmarkTime: Type.Optional(Type.Number()),
        },
        { additionalProperties: false },
      ),
    ),
  },
  { additionalProperties: false },
);

export const historyNavigationSchema = Type.Object(
  {
    sessionId: Type.String({ minLength: 1 }),
    targetId: Type.String({ minLength: 1 }),
    expectedLeafId: Type.Union([Type.String({ minLength: 1 }), Type.Null()]),
    summarize: Type.Optional(Type.Boolean()),
    customInstructions: Type.Optional(Type.String()),
  },
  { additionalProperties: false },
);

export const historyNavigationResultSchema = Type.Object(
  {
    sessionId: Type.String({ minLength: 1 }),
    status: Type.Union([
      Type.Literal("current"),
      Type.Literal("cancelled"),
      Type.Literal("aborted"),
      Type.Literal("navigated"),
    ]),
    leafId: Type.Union([Type.String({ minLength: 1 }), Type.Null()]),
    editorText: Type.Optional(Type.String()),
  },
  { additionalProperties: false },
);

export const historyLabelSchema = Type.Object(
  {
    sessionId: Type.String({ minLength: 1 }),
    targetId: Type.String({ minLength: 1 }),
    expectedLeafId: Type.Union([Type.String({ minLength: 1 }), Type.Null()]),
    label: Type.Union([Type.String(), Type.Null()]),
  },
  { additionalProperties: false },
);

const historyTextSchema = Type.Object(
  {
    sessionId: Type.String({ minLength: 1 }),
    targetId: Type.String({ minLength: 1 }),
  },
  { additionalProperties: false },
);

const historyTextResultSchema = Type.Object(
  { sessionId: Type.String({ minLength: 1 }), text: Type.String() },
  { additionalProperties: false },
);

export const sessionBranchSchema = Type.Union([
  Type.Object(
    {
      sessionId: Type.String({ minLength: 1 }),
      kind: Type.Literal("clear"),
      name: Type.Optional(Type.String({ minLength: 1 })),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      sessionId: Type.String({ minLength: 1 }),
      kind: Type.Literal("clone"),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      sessionId: Type.String({ minLength: 1 }),
      kind: Type.Literal("fork"),
      targetId: Type.String({ minLength: 1 }),
      expectedLeafId: Type.Union([Type.String({ minLength: 1 }), Type.Null()]),
    },
    { additionalProperties: false },
  ),
]);

export const sessionBranchResultSchema = Type.Union([
  Type.Object({ status: Type.Literal("cancelled") }, { additionalProperties: false }),
  Type.Object(
    {
      status: Type.Literal("created"),
      sessionId: Type.String({ minLength: 1 }),
      sessionFile: Type.String({ minLength: 1 }),
      cwd: Type.String({ minLength: 1 }),
      selectedText: Type.Optional(Type.String({ minLength: 1 })),
    },
    { additionalProperties: false },
  ),
]);

const clearReleaseSchema = Type.Object(
  {
    sessionId: Type.String({ minLength: 1 }),
    destinationId: Type.String({ minLength: 1 }),
  },
  { additionalProperties: false },
);

const clearReleaseResultSchema = Type.Object(
  { status: Type.Union([Type.Literal("released"), Type.Literal("shared")]) },
  { additionalProperties: false },
);

export const historyStopResultSchema = Type.Union([
  Type.Object(
    { ok: Type.Literal(true), stopped: Type.Literal(false) },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      ok: Type.Literal(true),
      stopped: Type.Literal(true),
      recallId: Type.Optional(Type.String({ minLength: 1 })),
    },
    { additionalProperties: false },
  ),
]);

export type SessionHistory = Static<typeof sessionHistorySchema>;
export type HistoryNavigation = Static<typeof historyNavigationSchema>;
export type HistoryNavigationResult = Static<typeof historyNavigationResultSchema>;
export type HistoryLabel = Static<typeof historyLabelSchema>;
export type HistoryText = Static<typeof historyTextSchema>;
export type SessionBranch = Static<typeof sessionBranchSchema>;
export type SessionBranchResult = Static<typeof sessionBranchResultSchema>;

export function validateClearRelease(value: unknown): Static<typeof clearReleaseSchema> {
  if (Value.Check(clearReleaseSchema, value)) return value;
  throw new Error("Invalid clear release request");
}

export function validateClearReleaseResult(
  value: unknown,
): Static<typeof clearReleaseResultSchema> {
  if (Value.Check(clearReleaseResultSchema, value)) return value;
  throw new Error("Invalid clear release result");
}

export function validateSessionHistory(value: unknown): SessionHistory {
  if (!Value.Check(sessionHistorySchema, value)) throw new Error("Invalid session history");
  const ids = new Set<string>();
  for (const entry of value.entries) {
    if (ids.has(entry.id) || (entry.parentId !== null && !ids.has(entry.parentId))) {
      throw new Error("Invalid session history hierarchy");
    }
    ids.add(entry.id);
  }
  if (value.leafId !== null && !ids.has(value.leafId)) {
    throw new Error("Invalid session history position");
  }
  if (value.latestUserMessageId !== null) {
    const entries = new Map(value.entries.map((entry) => [entry.id, entry]));
    let current = value.leafId;
    while (current !== null && current !== value.latestUserMessageId) {
      current = entries.get(current)?.parentId ?? null;
    }
    if (current === null || !entries.get(current)?.restoresText)
      throw new Error("Invalid latest user message");
  }
  return value;
}

export function validateHistoryNavigation(value: unknown): HistoryNavigation {
  if (Value.Check(historyNavigationSchema, value)) return value;
  throw new Error("Invalid history navigation");
}

export function validateHistoryNavigationResult(value: unknown): HistoryNavigationResult {
  if (Value.Check(historyNavigationResultSchema, value)) return value;
  throw new Error("Invalid history navigation result");
}

export function validateHistoryLabel(value: unknown): HistoryLabel {
  if (Value.Check(historyLabelSchema, value)) return value;
  throw new Error("Invalid history label");
}

export function validateHistoryText(value: unknown): HistoryText {
  if (Value.Check(historyTextSchema, value)) return value;
  throw new Error("Invalid history text request");
}

export function validateHistoryTextResult(value: unknown): Static<typeof historyTextResultSchema> {
  if (Value.Check(historyTextResultSchema, value)) return value;
  throw new Error("Invalid history text result");
}

export function validateSessionBranch(value: unknown): SessionBranch {
  if (Value.Check(sessionBranchSchema, value)) return value;
  throw new Error("Invalid session branch request");
}

export function validateSessionBranchResult(value: unknown): SessionBranchResult {
  if (Value.Check(sessionBranchResultSchema, value)) return value;
  throw new Error("Invalid session branch result");
}

export function validateHistoryStopResult(value: unknown): Static<typeof historyStopResultSchema> {
  if (Value.Check(historyStopResultSchema, value)) return value;
  throw new Error("Invalid history Stop result");
}
