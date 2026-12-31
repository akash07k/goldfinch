import { useCallback, useState, type RefObject } from "react";
import { toastForeground } from "../../feedback/foreground-toast";
import { useDeferredErrorToast } from "../../feedback/use-deferred-error-toast";
import { sendErrorText } from "./send-error-text";

export function useSendFeedback(active: RefObject<boolean>) {
  const [sendError, setSendError] = useState("");
  const [acceptedMessage, setAcceptedMessage] = useState("");
  const { report: reportSendError } = useDeferredErrorToast();

  const reportFailure = useCallback(
    (
      failure: unknown,
      uncertain: boolean,
      accepted: boolean,
      sessionId: string,
      sessionLabel: () => string,
    ) => {
      const detail = failure instanceof Error ? failure.message : "Cannot send the message.";
      const message =
        uncertain && !accepted
          ? `${detail} Send admission is uncertain; check the conversation before retrying.`
          : detail;
      setAcceptedMessage(accepted ? message : "");
      setSendError(message);
      const label = accepted ? "Send accepted" : "Cannot send";
      reportSendError(
        sendErrorText(message, label, active.current ? undefined : sessionLabel()),
        () => sendErrorText(message, label, sessionLabel()),
        `${sessionId}\0${label}\0${message}`,
      );
    },
    [active, reportSendError],
  );
  const reportEditedDraft = useCallback(
    (sessionLabel: () => string) => {
      const notice =
        "The message was sent, but this draft changed while it was sending and may still include sent text. Review it before sending again.";
      setAcceptedMessage(notice);
      setSendError(notice);
      toastForeground(
        sendErrorText(notice, "Message sent", active.current ? undefined : sessionLabel()),
        "warning",
      );
    },
    [active],
  );
  const feedback = sendError ? (
    <p>{sendError === acceptedMessage ? sendError : sendErrorText(sendError, "Cannot send")}</p>
  ) : null;
  return { setSendError, reportFailure, reportEditedDraft, feedback };
}
