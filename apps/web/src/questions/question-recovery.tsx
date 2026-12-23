import { useEffect, useId, useRef, useState } from "react";
import { questionFormEntries, type QuestionRecoveryRecord } from "contracts";
import { Button } from "@/components/ui/button";
import { announceForeground } from "../feedback/foreground-announcement";
import { writeClipboardText } from "../platform/clipboard";
import { captureRequestOwner } from "../platform/http";
import { questionAnswerText } from "./question-answer-text";
import { dismissQuestionRecovery, loadQuestionRecovery } from "./question-recovery-api";
import { subscribeQuestionRecoveryChanges } from "./question-recovery-events";

type Recovery = Awaited<ReturnType<typeof loadQuestionRecovery>>;

function identity(record: QuestionRecoveryRecord) {
  return JSON.stringify([
    record.sessionId,
    record.requestId,
    record.toolCallId,
    record.submissionId,
  ]);
}

export function QuestionRecovery({ connected }: { connected: boolean }) {
  const [snapshot, setSnapshot] = useState<{ data: Recovery; owner: () => boolean }>();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<QuestionRecoveryRecord>();
  const generation = useRef(0);
  const pendingFocus = useRef<{ record: QuestionRecoveryRecord; target: "keep" | "dismiss" }>(
    undefined,
  );
  const focusAfterDismissal = useRef(false);
  const sectionRef = useRef<HTMLElement>(null);
  const checkRef = useRef<HTMLButtonElement>(null);
  const warningId = useId();
  const recovery = snapshot?.owner() ? snapshot.data : undefined;

  function focusPending(
    button: HTMLButtonElement | null,
    record: QuestionRecoveryRecord,
    target: "keep" | "dismiss",
  ) {
    if (
      !button ||
      pendingFocus.current?.record !== record ||
      pendingFocus.current.target !== target
    )
      return;
    button.focus();
    pendingFocus.current = undefined;
  }

  useEffect(() => subscribeQuestionRecoveryChanges(() => setRefresh((value) => value + 1)), []);

  useEffect(() => {
    if (busy || !focusAfterDismissal.current) return;
    focusAfterDismissal.current = false;
    const focused = document.activeElement;
    if (focused === document.body || sectionRef.current?.contains(focused))
      checkRef.current?.focus();
  }, [busy]);

  function report(message: string) {
    setNotice(message);
    announceForeground(message);
  }

  useEffect(() => {
    if (!connected) return;
    let active = true;
    const request = ++generation.current;
    const owner = captureRequestOwner();
    void loadQuestionRecovery().then(
      (result) => {
        if (!active || !owner() || request !== generation.current) return;
        setSnapshot({ data: result, owner });
        setConfirm(undefined);
        setError("");
      },
      (failure: unknown) => {
        if (!active || !owner() || request !== generation.current) return;
        setError(failure instanceof Error ? failure.message : "Cannot load saved answers.");
      },
    );
    return () => {
      active = false;
    };
  }, [connected, refresh]);

  async function dismiss(record: QuestionRecoveryRecord) {
    generation.current++;
    setBusy(true);
    setError("");
    setNotice("");
    const owner = captureRequestOwner();
    try {
      const status = await dismissQuestionRecovery(record);
      if (!owner()) return;
      if (status === "unknown") {
        report("The saved answer is no longer available; its removal could not be confirmed.");
      } else {
        report("Saved answer dismissed.");
      }
      focusAfterDismissal.current = true;
      setConfirm(undefined);
      setRefresh((value) => value + 1);
    } catch (failure) {
      if (owner())
        setError(failure instanceof Error ? failure.message : "Cannot dismiss saved answer.");
    } finally {
      setBusy(false);
    }
  }

  async function copy(record: QuestionRecoveryRecord) {
    setError("");
    try {
      if (await writeClipboardText(JSON.stringify(record.response, null, 2)))
        report("Answer copied.");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Cannot copy answer.");
    }
  }

  if (!connected || (!recovery?.records.length && !recovery?.unreadable && !error && !notice))
    return null;
  return (
    <section ref={sectionRef} aria-label="Saved question answers">
      <Button
        ref={checkRef}
        type="button"
        disabled={busy}
        onClick={() => setRefresh((value) => value + 1)}
      >
        Check saved answers
      </Button>
      {error && <p role="alert">{error}</p>}
      {notice && <p>{notice}</p>}
      {recovery?.unreadable ? (
        <p role="alert">Some saved answers could not be read. They have not been dismissed.</p>
      ) : null}
      {recovery?.records.length ? (
        <details>
          <summary>Review saved answers ({recovery.records.length})</summary>
          <p>These answers may already have reached the session. Review before using them.</p>
          {recovery.records.map((record) => (
            <section key={identity(record)}>
              <h3>{record.form.message}</h3>
              <p>Session: {record.sessionId}</p>
              <p>Request: {record.requestId}</p>
              <p>Tool call: {record.toolCallId}</p>
              <p>
                Answered by:{" "}
                {record.provenance.kind === "user"
                  ? "User"
                  : `Session ${record.provenance.sessionId}`}
              </p>
              {record.response.outcome === "answered" ? (
                questionFormEntries(record.form).map(([name, field]) => {
                  const answer =
                    record.response.outcome === "answered" ? record.response.answers[name] : null;
                  if (!answer) return null;
                  return (
                    <div key={name}>
                      <h4>{field.title || name || "Question"}</h4>
                      <p>{questionAnswerText(field, answer)}</p>
                      {"comment" in answer && answer.comment !== undefined && (
                        <p>Comment: {answer.comment}</p>
                      )}
                    </div>
                  );
                })
              ) : (
                <p>Outcome: {record.response.outcome}</p>
              )}
              <details>
                <summary>Show exact response</summary>
                <pre>{JSON.stringify(record.response, null, 2)}</pre>
              </details>
              <Button type="button" disabled={busy} onClick={() => void copy(record)}>
                Copy answer
              </Button>
              {confirm === record ? (
                <>
                  <p id={warningId}>
                    This answer may not be recorded in the session. Dismiss it anyway?
                  </p>
                  <Button
                    type="button"
                    disabled={busy}
                    focusableWhenDisabled
                    onClick={() => void dismiss(record)}
                  >
                    Confirm dismissal
                  </Button>
                  <Button
                    ref={(button) => focusPending(button, record, "keep")}
                    type="button"
                    disabled={busy}
                    aria-describedby={warningId}
                    onClick={() => {
                      pendingFocus.current = { record, target: "dismiss" };
                      setConfirm(undefined);
                    }}
                  >
                    Keep answer
                  </Button>
                </>
              ) : (
                <Button
                  ref={(button) => focusPending(button, record, "dismiss")}
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    pendingFocus.current = { record, target: "keep" };
                    setConfirm(record);
                  }}
                >
                  Dismiss saved answer
                </Button>
              )}
            </section>
          ))}
        </details>
      ) : null}
    </section>
  );
}
