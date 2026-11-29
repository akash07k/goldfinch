import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import type { InputRequest, InputResponse, QuestionPresentation } from "contracts";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { respondToInput } from "../conversation/conversation";
import { emptyQuestionDraft } from "./question-draft";
import { QuestionPanel } from "./question-panel";

type Request = Extract<InputRequest, { method: "question" }>;

export function QuestionRequest({
  request,
  foreground,
  connected,
  presentation,
  inlineTarget,
  open,
  returnFocus,
  onHeading,
  onClose,
  onAnswerStart,
  onAnswerSuccess,
  onAnswerFailure,
}: {
  request: Request;
  foreground: boolean;
  connected: boolean;
  presentation: QuestionPresentation;
  inlineTarget: HTMLElement | null;
  open: boolean;
  returnFocus: RefObject<HTMLElement | null>;
  onHeading: (heading: HTMLHeadingElement | null) => void;
  onClose: () => void;
  onAnswerStart: () => void;
  onAnswerSuccess?: () => void;
  onAnswerFailure: (message: string) => void;
}) {
  const [answers, setAnswers] = useState(() => emptyQuestionDraft(request));
  const [answering, setAnswering] = useState(false);
  const [error, setError] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const inFlight = useRef(false);

  useLayoutEffect(() => {
    if (!foreground || presentation !== "inline" || !inlineTarget) return;
    return () => {
      if (!heading.current?.closest("section")?.contains(document.activeElement)) return;
      queueMicrotask(() => {
        if (document.activeElement !== document.body && document.activeElement?.isConnected) return;
        document.getElementById("conversation-draft")?.focus();
      });
    };
  }, [foreground, presentation, inlineTarget]);

  async function answer(value: InputResponse["value"]) {
    if (inFlight.current || !connected) return;
    inFlight.current = true;
    setAnswering(true);
    setError("");
    onAnswerStart();
    try {
      await respondToInput({ sessionId: request.sessionId, id: request.id, value });
      onAnswerSuccess?.();
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : "Cannot answer the question.";
      onAnswerFailure(message);
      setError(message);
      setAnswering(false);
      inFlight.current = false;
    }
  }

  if (!foreground || (presentation === "inline" && !inlineTarget)) return null;
  const panel = (
    <>
      <QuestionPanel
        request={request}
        answers={answers}
        onChange={setAnswers}
        onSubmit={(value) => void answer(value)}
        onCancel={() => void answer(null)}
        disabled={answering || !connected}
        submitting={answering}
        dialogTitle={presentation === "modal"}
        headingRef={(element) => {
          heading.current = element;
          onHeading(element);
        }}
      >
        {presentation === "modal" && (
          <Button type="button" variant="outline" disabled={answering} onClick={onClose}>
            Handle later
          </Button>
        )}
      </QuestionPanel>
      {!connected && <p>Reconnect before answering this question.</p>}
      {error && <p>{error}</p>}
    </>
  );
  if (presentation === "inline") return inlineTarget ? createPortal(panel, inlineTarget) : null;
  if (!open) return null;
  return (
    <Dialog
      open
      onOpenChange={(next, details) => {
        if (next) return;
        if (!answering) onClose();
        else details.cancel();
      }}
    >
      <DialogContent
        initialFocus={heading}
        finalFocus={() =>
          returnFocus.current?.isConnected && !returnFocus.current.closest("[hidden]")
            ? returnFocus.current
            : document.getElementById("conversation-draft")
        }
        showCloseButton={false}
        className="max-h-[calc(100vh-2rem)] overflow-y-auto"
      >
        {panel}
      </DialogContent>
    </Dialog>
  );
}
