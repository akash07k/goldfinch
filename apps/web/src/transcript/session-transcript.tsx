import { useLayoutEffect, useRef, type Ref } from "react";
import type { ConversationState, QuestionPresentation, ReadingSettings } from "contracts";
import { Transcript } from "./transcript";
import type { TranscriptMessage } from "./data/transcript-messages";
import { useDeferredErrorToast } from "../feedback/use-deferred-error-toast";
import { useSessionReferences } from "../sessions/session-references";

export function SessionTranscript({
  session,
  messages,
  reading,
  questionPresentation,
  inlineQuestionsRef,
}: {
  session: ConversationState["session"];
  messages: TranscriptMessage[];
  reading?: ReadingSettings;
  questionPresentation: QuestionPresentation;
  inlineQuestionsRef: Ref<HTMLDivElement>;
}) {
  const { report } = useDeferredErrorToast();
  const references = useSessionReferences();
  const sessionId = session?.sessionId;
  const current = useRef(sessionId);
  const label = references.capture(sessionId ?? "");
  useLayoutEffect(() => {
    current.current = sessionId;
  }, [sessionId]);
  function reportCopyError(message: string) {
    const contextual = () => `${message} Session: ${label()}`;
    report(
      current.current === sessionId ? message : contextual(),
      contextual,
      `${sessionId}\0${message}`,
    );
  }
  if (!session) return null;
  return (
    <Transcript
      key={`transcript:${session.sessionId}`}
      messages={messages}
      hideThinkingBlock={
        reading?.respectPiReasoningVisibility ? session.hideThinkingBlock : undefined
      }
      headingLevels={reading?.headingLevels}
      loadSize={reading?.transcriptLoadSize}
      reading={reading}
      inlineQuestionsRef={inlineQuestionsRef}
      hasInlineQuestions={
        questionPresentation === "inline" &&
        (Boolean(session.questions?.length) ||
          session.inputs.some((input) => input.method === "question"))
      }
      onCopyError={reportCopyError}
    />
  );
}
