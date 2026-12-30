import { Type, type Static } from "typebox";
import { Value } from "../schema-value.js";
import { attachmentSchema } from "./attachment.js";
import { questionFormRequestSchema } from "./question-form.js";

const identity = {
  id: Type.String({ minLength: 1 }),
  sessionId: Type.String({ minLength: 1 }),
  title: Type.String(),
};

export const inputRequestSchema = Type.Union([
  Type.Object(
    {
      ...identity,
      method: Type.Literal("select"),
      options: Type.Array(Type.String()),
      expiresAt: Type.Optional(Type.Number()),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      ...identity,
      method: Type.Literal("confirm"),
      message: Type.String(),
      expiresAt: Type.Optional(Type.Number()),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      ...identity,
      method: Type.Literal("input"),
      placeholder: Type.Optional(Type.String()),
      mcpAuthorizationUrl: Type.Optional(Type.String({ pattern: "^https?://" })),
      expiresAt: Type.Optional(Type.Number()),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    { ...identity, method: Type.Literal("editor"), prefill: Type.Optional(Type.String()) },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      ...identity,
      method: Type.Literal("project-trust"),
      parent: Type.Optional(Type.String({ minLength: 1 })),
    },
    { additionalProperties: false },
  ),
]);

export const inputResponseSchema = Type.Object(
  {
    sessionId: Type.String({ minLength: 1 }),
    id: Type.String({ minLength: 1 }),
    value: Type.Union([Type.String(), Type.Boolean(), Type.Null()]),
  },
  { additionalProperties: false },
);

export const openConversationSchema = Type.Union([
  Type.Object(
    {
      cwd: Type.String({ minLength: 1 }),
      sessionFile: Type.Optional(Type.String({ minLength: 1 })),
      name: Type.Optional(Type.String({ minLength: 1 })),
      selectionId: Type.Optional(Type.String({ minLength: 1 })),
    },
    { additionalProperties: false },
  ),
  Type.Object({ chat: Type.Literal(true) }, { additionalProperties: false }),
]);

export const stopConversationSchema = Type.Object(
  { sessionId: Type.String({ minLength: 1 }) },
  { additionalProperties: false },
);

export const transcriptPageRequestSchema = Type.Object(
  {
    sessionId: Type.String({ minLength: 1 }),
    anchor: Type.String({ minLength: 1 }),
    end: Type.String({ minLength: 1 }),
    limit: Type.Integer({ minimum: 1 }),
    direction: Type.Optional(Type.Union([Type.Literal("older"), Type.Literal("newer")])),
  },
  { additionalProperties: false },
);

export const transcriptPageResultSchema = Type.Object(
  {
    entries: Type.Array(
      Type.Object(
        { id: Type.String({ minLength: 1 }), entry: Type.Unknown() },
        { additionalProperties: false },
      ),
    ),
    anchor: Type.String({ minLength: 1 }),
    before: Type.Optional(Type.String({ minLength: 1 })),
    end: Type.Optional(Type.String({ minLength: 1 })),
    hasNewer: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false },
);

export const acknowledgeRecallSchema = Type.Object(
  { sessionId: Type.String({ minLength: 1 }), id: Type.String({ minLength: 1 }) },
  { additionalProperties: false },
);

export const claimRecallSchema = Type.Object(
  {
    sessionId: Type.String({ minLength: 1 }),
    id: Type.String({ minLength: 1 }),
    review: Type.Boolean(),
  },
  { additionalProperties: false },
);

export const claimRecallResultSchema = Type.Object(
  {
    status: Type.Union([
      Type.Literal("claimed"),
      Type.Literal("other"),
      Type.Literal("review"),
      Type.Literal("gone"),
    ]),
  },
  { additionalProperties: false },
);

export const editorActionSchema = Type.Object(
  {
    id: Type.String({ minLength: 1 }),
    method: Type.Union([Type.Literal("replace"), Type.Literal("paste")]),
    text: Type.String(),
    status: Type.Union([Type.Literal("pending"), Type.Literal("claimed")]),
  },
  { additionalProperties: false },
);

export const editorActionClaimSchema = Type.Object(
  {
    sessionId: Type.String({ minLength: 1 }),
    id: Type.String({ minLength: 1 }),
    review: Type.Boolean(),
  },
  { additionalProperties: false },
);

export const editorActionClaimResultSchema = Type.Object(
  {
    status: Type.Union([
      Type.Literal("claimed"),
      Type.Literal("review"),
      Type.Literal("other"),
      Type.Literal("uncertain"),
    ]),
  },
  { additionalProperties: false },
);

export const acknowledgeEditorActionSchema = Type.Object(
  {
    sessionId: Type.String({ minLength: 1 }),
    id: Type.String({ minLength: 1 }),
    error: Type.Optional(Type.String({ minLength: 1 })),
  },
  { additionalProperties: false },
);

export const promptConversationSchema = Type.Object(
  {
    sessionId: Type.String({ minLength: 1 }),
    text: Type.String(),
    mode: Type.Optional(Type.Union([Type.Literal("steer"), Type.Literal("followUp")])),
    attachments: Type.Optional(Type.Array(attachmentSchema)),
  },
  { additionalProperties: false },
);

export const modelSelectionSchema = Type.Object(
  {
    sessionId: Type.String({ minLength: 1 }),
    provider: Type.String({ minLength: 1 }),
    id: Type.String({ minLength: 1 }),
  },
  { additionalProperties: false },
);

export const thinkingLevelSchema = Type.Union([
  Type.Literal("off"),
  Type.Literal("minimal"),
  Type.Literal("low"),
  Type.Literal("medium"),
  Type.Literal("high"),
  Type.Literal("xhigh"),
  Type.Literal("max"),
]);

export const thinkingSelectionSchema = Type.Object(
  { sessionId: Type.String({ minLength: 1 }), level: thinkingLevelSchema },
  { additionalProperties: false },
);

const modelChoice = Type.Object(
  {
    provider: Type.String(),
    id: Type.String(),
    name: Type.String(),
    label: Type.Optional(Type.String()),
    rank: Type.Optional(Type.Number()),
  },
  { additionalProperties: false },
);

export const modelCatalogSchema = Type.Object(
  { scoped: Type.Array(modelChoice), all: Type.Array(modelChoice) },
  { additionalProperties: false },
);

export const thinkingResultSchema = Type.Object(
  { level: Type.Union([thinkingLevelSchema, Type.Null()]) },
  { additionalProperties: false },
);

export const conversationSelectionSchema = Type.Object(
  {
    cwd: Type.String({ minLength: 1 }),
    sessionFile: Type.String({ minLength: 1 }),
    persistence: Type.Union([
      Type.Literal("unpersisted"),
      Type.Literal("uncertain"),
      Type.Literal("persisted"),
    ]),
    draft: Type.String(),
  },
  { additionalProperties: false },
);

export const sessionVisitSchema = Type.Object(
  { cwd: Type.String({ minLength: 1 }), sessionFile: Type.String({ minLength: 1 }) },
  { additionalProperties: false },
);

export const sessionVisitsSchema = Type.Object(
  { visits: Type.Array(sessionVisitSchema) },
  { additionalProperties: false },
);

export const selectionResponseSchema = Type.Object(
  { selection: Type.Union([Type.Null(), conversationSelectionSchema]) },
  { additionalProperties: false },
);

export const openConversationResultSchema = Type.Object(
  { sessionId: Type.String({ minLength: 1 }) },
  { additionalProperties: false },
);

export const conversationActionResultSchema = Type.Object(
  { ok: Type.Literal(true) },
  { additionalProperties: false },
);

export const stopConversationResultSchema = Type.Object(
  { ok: Type.Literal(true), recallId: Type.Optional(Type.String({ minLength: 1 })) },
  { additionalProperties: false },
);

export const queueRecallResultSchema = Type.Object(
  { ok: Type.Literal(true), count: Type.Integer({ minimum: 0 }) },
  { additionalProperties: false },
);

const diagnostic = Type.Object(
  {
    type: Type.Union([Type.Literal("info"), Type.Literal("warning"), Type.Literal("error")]),
    message: Type.String(),
  },
  { additionalProperties: false },
);

const responseOutcome = Type.Object(
  {
    id: Type.String({ minLength: 1 }),
    status: Type.Union([Type.Literal("finished"), Type.Literal("failed"), Type.Literal("stopped")]),
  },
  { additionalProperties: false },
);

const extensionUI = Type.Object(
  {
    statuses: Type.Array(
      Type.Object({ key: Type.String(), text: Type.String() }, { additionalProperties: false }),
    ),
    workingMessage: Type.Optional(Type.String()),
    title: Type.Optional(Type.String({ minLength: 1 })),
    widgets: Type.Array(
      Type.Object(
        {
          key: Type.String(),
          lines: Type.Array(Type.String()),
          placement: Type.Union([Type.Literal("aboveEditor"), Type.Literal("belowEditor")]),
        },
        { additionalProperties: false },
      ),
    ),
  },
  { additionalProperties: false },
);

const backgroundSession = Type.Object(
  {
    sessionId: Type.String({ minLength: 1 }),
    cwd: Type.String({ minLength: 1 }),
    kind: Type.Optional(Type.Literal("chat")),
    sessionFile: Type.Optional(Type.String({ minLength: 1 })),
    name: Type.Optional(Type.String()),
    status: Type.Union([
      Type.Literal("starting"),
      Type.Literal("ready"),
      Type.Literal("closed"),
      Type.Literal("failed"),
    ]),
    idle: Type.Boolean(),
    waiting: Type.Boolean(),
    responseOutcome: Type.Optional(responseOutcome),
    editorActions: Type.Optional(Type.Array(editorActionSchema)),
    inputs: Type.Array(inputRequestSchema),
    questions: Type.Optional(Type.Array(questionFormRequestSchema)),
    diagnostics: Type.Array(diagnostic),
  },
  { additionalProperties: false },
);

const contextUsage = Type.Object(
  {
    tokens: Type.Union([Type.Number(), Type.Null()]),
    contextWindow: Type.Number(),
    percent: Type.Union([Type.Number(), Type.Null()]),
  },
  { additionalProperties: false },
);

const conversationState = Type.Object(
  {
    type: Type.Literal("conversation-state"),
    background: Type.Optional(Type.Array(backgroundSession)),
    selectionId: Type.Optional(Type.String({ minLength: 1 })),
    session: Type.Union([
      Type.Null(),
      Type.Object(
        {
          sessionId: Type.String({ minLength: 1 }),
          cwd: Type.String({ minLength: 1 }),
          kind: Type.Optional(Type.Literal("chat")),
          sessionFile: Type.Optional(Type.String({ minLength: 1 })),
          name: Type.Optional(Type.String()),
          status: Type.Union([
            Type.Literal("starting"),
            Type.Literal("ready"),
            Type.Literal("closed"),
            Type.Literal("failed"),
          ]),
          idle: Type.Boolean(),
          activity: Type.Optional(
            Type.Union([
              Type.Literal("starting"),
              Type.Literal("closed"),
              Type.Literal("failed"),
              Type.Literal("waiting"),
              Type.Literal("stopping"),
              Type.Literal("compacting"),
              Type.Literal("streaming"),
              Type.Literal("working"),
              Type.Literal("idle"),
            ]),
          ),
          model: Type.Optional(modelChoice),
          hideThinkingBlock: Type.Optional(Type.Boolean()),
          thinkingLevel: Type.Optional(Type.String()),
          thinkingLevels: Type.Optional(Type.Array(thinkingLevelSchema)),
          contextUsage: Type.Optional(contextUsage),
          canSend: Type.Optional(Type.Boolean()),
          recalls: Type.Optional(
            Type.Array(
              Type.Object(
                {
                  id: Type.String(),
                  steering: Type.Array(Type.String()),
                  followUp: Type.Array(Type.String()),
                  uncertain: Type.Boolean(),
                },
                { additionalProperties: false },
              ),
            ),
          ),
          responseOutcome: Type.Optional(responseOutcome),
          extensionUI: Type.Optional(extensionUI),
          editorActions: Type.Optional(Type.Array(editorActionSchema)),
          inputs: Type.Array(inputRequestSchema),
          questions: Type.Optional(Type.Array(questionFormRequestSchema)),
          diagnostics: Type.Array(diagnostic),
          queues: Type.Optional(
            Type.Object(
              { steering: Type.Array(Type.String()), followUp: Type.Array(Type.String()) },
              { additionalProperties: false },
            ),
          ),
          entries: Type.Array(
            Type.Object(
              { id: Type.String({ minLength: 1 }), entry: Type.Unknown() },
              { additionalProperties: false },
            ),
          ),
          transcriptWindow: Type.Optional(
            Type.Object(
              {
                anchor: Type.Optional(Type.String({ minLength: 1 })),
                before: Type.Optional(Type.String({ minLength: 1 })),
                revision: Type.Optional(Type.String({ minLength: 1 })),
                limit: Type.Integer({ minimum: 1 }),
              },
              { additionalProperties: false },
            ),
          ),
          streaming: Type.Optional(
            Type.Object(
              { id: Type.String({ minLength: 1 }), message: Type.Unknown() },
              { additionalProperties: false },
            ),
          ),
        },
        { additionalProperties: false },
      ),
    ]),
  },
  { additionalProperties: false },
);

export const conversationEventSchema = Type.Union([
  conversationState,
  Type.Object(
    {
      type: Type.Literal("conversation-context-usage"),
      sessionId: Type.String({ minLength: 1 }),
      contextUsage: Type.Union([contextUsage, Type.Null()]),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      type: Type.Literal("conversation-event"),
      sessionId: Type.String({ minLength: 1 }),
      messageId: Type.Optional(Type.String({ minLength: 1 })),
      event: Type.Object({ type: Type.String({ minLength: 1 }) }, { additionalProperties: true }),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      type: Type.Literal("conversation-feedback"),
      sessionId: Type.String({ minLength: 1 }),
      kind: Type.Union([
        Type.Literal("submission"),
        Type.Literal("steering-queued"),
        Type.Literal("follow-up-queued"),
      ]),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      type: Type.Literal("conversation-notice"),
      sessionId: Type.String({ minLength: 1 }),
      level: Type.Union([Type.Literal("info"), Type.Literal("warning"), Type.Literal("error")]),
      message: Type.String(),
    },
    { additionalProperties: false },
  ),
]);

export type InputRequest = Static<typeof inputRequestSchema>;
export type InputResponse = Static<typeof inputResponseSchema>;
export type OpenConversation = Static<typeof openConversationSchema>;
export type StopConversation = Static<typeof stopConversationSchema>;
export type TranscriptPageRequest = Static<typeof transcriptPageRequestSchema>;
export type TranscriptPageResult = Static<typeof transcriptPageResultSchema>;
export type AcknowledgeRecall = Static<typeof acknowledgeRecallSchema>;
export type EditorAction = Static<typeof editorActionSchema>;
export type AcknowledgeEditorAction = Static<typeof acknowledgeEditorActionSchema>;
export type PromptConversation = Static<typeof promptConversationSchema>;
export type ModelSelection = Static<typeof modelSelectionSchema>;
export type ThinkingSelection = Static<typeof thinkingSelectionSchema>;
export type ConversationSelection = Static<typeof conversationSelectionSchema>;
export type SessionVisit = Static<typeof sessionVisitSchema>;
export type SessionVisits = Static<typeof sessionVisitsSchema>;
export type SelectionResponse = Static<typeof selectionResponseSchema>;
export type OpenConversationResult = Static<typeof openConversationResultSchema>;
export type ConversationEvent = Static<typeof conversationEventSchema>;
export type ConversationState = Static<typeof conversationState>;

export function validateInputRequest(value: unknown): InputRequest {
  if (Value.Check(inputRequestSchema, value)) return value;
  throw new Error("Invalid input request");
}

export function validateInputResponse(value: unknown): InputResponse {
  if (Value.Check(inputResponseSchema, value)) return value;
  throw new Error("Invalid input response");
}

export function validateOpenConversation(value: unknown): OpenConversation {
  if (Value.Check(openConversationSchema, value)) return value;
  throw new Error("Invalid conversation selection");
}

export function validateStopConversation(value: unknown): StopConversation {
  if (Value.Check(stopConversationSchema, value)) return value;
  throw new Error("Invalid Stop request");
}

export function validateTranscriptPageRequest(value: unknown): TranscriptPageRequest {
  if (Value.Check(transcriptPageRequestSchema, value)) return value;
  throw new Error("Invalid transcript page request");
}

export function validateTranscriptPageResult(value: unknown): TranscriptPageResult {
  if (Value.Check(transcriptPageResultSchema, value)) return value;
  throw new Error("Invalid transcript page");
}

export function validateAcknowledgeRecall(value: unknown): AcknowledgeRecall {
  if (Value.Check(acknowledgeRecallSchema, value)) return value;
  throw new Error("Invalid recall acknowledgement");
}

export function validateClaimRecall(value: unknown): Static<typeof claimRecallSchema> {
  if (Value.Check(claimRecallSchema, value)) return value;
  throw new Error("Invalid recall claim");
}

export function validateClaimRecallResult(value: unknown): Static<typeof claimRecallResultSchema> {
  if (Value.Check(claimRecallResultSchema, value)) return value;
  throw new Error("Invalid recall claim result");
}

export function validateEditorActionClaim(value: unknown): Static<typeof editorActionClaimSchema> {
  if (Value.Check(editorActionClaimSchema, value)) return value;
  throw new Error("Invalid editor action claim");
}

export function validateEditorActionClaimResult(
  value: unknown,
): Static<typeof editorActionClaimResultSchema> {
  if (Value.Check(editorActionClaimResultSchema, value)) return value;
  throw new Error("Invalid editor action claim result");
}

export function validateAcknowledgeEditorAction(value: unknown): AcknowledgeEditorAction {
  if (Value.Check(acknowledgeEditorActionSchema, value)) return value;
  throw new Error("Invalid editor action acknowledgement");
}

export function validatePromptConversation(value: unknown): PromptConversation {
  if (
    Value.Check(promptConversationSchema, value) &&
    (value.text.trim() || value.attachments?.length)
  )
    return value;
  throw new Error("Invalid prompt");
}

export function validateModelSelection(value: unknown): ModelSelection {
  if (Value.Check(modelSelectionSchema, value)) return value;
  throw new Error("Invalid model selection");
}

export function validateThinkingSelection(value: unknown): ThinkingSelection {
  if (Value.Check(thinkingSelectionSchema, value)) return value;
  throw new Error("Invalid thinking selection");
}

export function validateModelCatalog(value: unknown): Static<typeof modelCatalogSchema> {
  if (Value.Check(modelCatalogSchema, value)) return value;
  throw new Error("Invalid model catalog");
}

export function validateThinkingResult(value: unknown): Static<typeof thinkingResultSchema> {
  if (Value.Check(thinkingResultSchema, value)) return value;
  throw new Error("Invalid thinking result");
}

export function validateConversationSelection(value: unknown): ConversationSelection {
  if (Value.Check(conversationSelectionSchema, value)) return value;
  throw new Error("Invalid conversation selection");
}

export function validateSessionVisits(value: unknown): SessionVisits {
  if (Value.Check(sessionVisitsSchema, value)) return value;
  throw new Error("Invalid session visit history");
}

export function validateSelectionResponse(value: unknown): SelectionResponse {
  if (Value.Check(selectionResponseSchema, value)) return value;
  throw new Error("Invalid selection response");
}

export function validateOpenConversationResult(value: unknown): OpenConversationResult {
  if (Value.Check(openConversationResultSchema, value)) return value;
  throw new Error("Invalid open conversation result");
}

export function validateConversationActionResult(value: unknown): { ok: true } {
  if (Value.Check(conversationActionResultSchema, value)) return value;
  throw new Error("Invalid conversation action result");
}

export function validateStopConversationResult(
  value: unknown,
): Static<typeof stopConversationResultSchema> {
  if (Value.Check(stopConversationResultSchema, value)) return value;
  throw new Error("Invalid conversation action result");
}

export function validateQueueRecallResult(value: unknown): Static<typeof queueRecallResultSchema> {
  if (Value.Check(queueRecallResultSchema, value)) return value;
  throw new Error("Invalid queue recall result");
}

export function validateConversationEvent(value: unknown): ConversationEvent {
  if (Value.Check(conversationEventSchema, value)) return value;
  throw new Error("Invalid conversation event");
}
