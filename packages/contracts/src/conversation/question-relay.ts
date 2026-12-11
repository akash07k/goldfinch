import { Type } from "@sinclair/typebox";
import { questionFormSubmissionSchema } from "./question-form.js";

const identity = Type.String({ minLength: 1 });
const options = { additionalProperties: false };

export const listPendingQuestionsSchema = Type.Object({}, options);

export const requestQuestionRelaySchema = Type.Object(
  { sessionId: identity, requestId: identity },
  options,
);

export const answerRelayedQuestionSchema = Type.Object(
  { relayId: identity, submission: questionFormSubmissionSchema },
  options,
);
