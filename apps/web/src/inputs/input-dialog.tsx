import { useId, useLayoutEffect, useRef, useState } from "react";
import { defaultFeedbackSettings, type InputRequest, type InputResponse } from "contracts";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { respondToInput } from "../conversation/conversation";
import { toastForeground } from "../feedback/foreground-toast";
import { InputCountdown } from "./input-countdown";

const nativeControl =
  "w-full rounded-md border border-input bg-transparent px-3 py-2 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none";

export type InputDraft = { text: string; option?: number };

export function InputDialog({
  request,
  connected,
  countdown = true,
  warningSeconds = defaultFeedbackSettings.inputWarningSeconds,
  warned,
  draft,
  onDraftChange,
  onHandleLater,
  onAnswerStart,
  onAnswerSuccess,
  onAnswerFailure,
}: {
  request: InputRequest;
  connected: boolean;
  countdown?: boolean;
  warningSeconds?: readonly number[];
  warned?: Set<number>;
  draft?: InputDraft;
  onDraftChange?: (draft: InputDraft) => void;
  onHandleLater: () => void;
  onAnswerStart?: (noticeReported?: boolean) => void;
  onAnswerSuccess?: () => void;
  onAnswerFailure?: (message: string) => void;
}) {
  const [text, setText] = useState(
    draft?.text ?? (request.method === "editor" ? (request.prefill ?? "") : ""),
  );
  const [option, setOption] = useState<number | undefined>(draft?.option);
  const [answering, setAnswering] = useState(false);
  const inFlight = useRef(false);
  const [error, setError] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [ownWarnings] = useState(() => new Set<number>());
  const signIn = request.method === "input" ? request.mcpAuthorizationUrl : undefined;
  const title = useRef<HTMLHeadingElement>(null);
  const keepEditing = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const warningId = useId();
  const opener = useRef<HTMLElement>(null);
  const wasConfirming = useRef(false);
  const initialText = request.method === "editor" ? (request.prefill ?? "") : "";
  const hasDraft =
    ((request.method === "input" || request.method === "editor") && text !== initialText) ||
    (request.method === "select" && option !== undefined);

  useLayoutEffect(() => {
    if (confirming) keepEditing.current?.focus();
    else if (wasConfirming.current) {
      const focused = document.activeElement;
      const target = opener.current;
      if (focused === title.current || focused === document.body || !focused?.isConnected)
        (target?.isConnected && !target.matches(':disabled, [aria-disabled="true"]')
          ? target
          : title.current
        )?.focus();
    }
    wasConfirming.current = confirming;
  }, [confirming]);

  async function answer(value: InputResponse["value"]) {
    if (inFlight.current || !connected) return;
    if (
      "expiresAt" in request &&
      request.expiresAt !== undefined &&
      Date.now() >= request.expiresAt
    ) {
      const message = "This input request has expired.";
      if (error !== message) {
        setError(message);
        if (toastForeground(message, "error")) onAnswerStart?.(true);
      }
      return;
    }
    inFlight.current = true;
    setAnswering(true);
    setError("");
    onAnswerStart?.();
    try {
      await respondToInput({ sessionId: request.sessionId, id: request.id, value });
      onAnswerSuccess?.();
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : "Cannot answer the request.";
      if (onAnswerFailure) onAnswerFailure(message);
      else toastForeground(message, "error");
      setError(message);
      inFlight.current = false;
      setAnswering(false);
    }
  }

  function cancel() {
    if (answering) return;
    if (hasDraft) setConfirming(true);
    else void answer(null);
  }

  const busy = answering || !connected;
  const selected =
    request.method === "select" && option !== undefined ? request.options[option] : undefined;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (open || answering) return;
        if (confirming) setConfirming(false);
        else onHandleLater();
      }}
    >
      <DialogContent
        data-input-request-session={request.sessionId}
        initialFocus={title}
        showCloseButton={false}
        onFocusCapture={(event) => {
          if (!confirming && event.target instanceof HTMLElement) opener.current = event.target;
        }}
      >
        <DialogHeader>
          <DialogTitle id={titleId} ref={title} tabIndex={-1}>
            {confirming ? "Cancel input request?" : request.title || "Input request"}
          </DialogTitle>
          {confirming && (
            <DialogDescription id={warningId}>
              Your unfinished answer will be discarded.
            </DialogDescription>
          )}
          {!confirming && request.method === "project-trust" && (
            <DialogDescription>
              Saved decisions are shared with Pi. Trust allows project resources to load; it does
              not sandbox tools. Session-only decisions are not saved.
              {request.parent && ` Trusting ${request.parent} also applies to its descendants.`}
            </DialogDescription>
          )}
          {!confirming && request.method === "confirm" && (
            <DialogDescription className="whitespace-pre-wrap break-words">
              {request.message}
            </DialogDescription>
          )}
        </DialogHeader>
        {!connected && <p>Reconnect before answering this request.</p>}
        {!confirming && signIn && (
          <p>
            <a href={signIn} target="_blank" rel="noopener noreferrer">
              Open MCP sign-in page
            </a>
          </p>
        )}
        {"expiresAt" in request && request.expiresAt !== undefined && (
          <InputCountdown
            expiresAt={request.expiresAt}
            visible={countdown}
            warningSeconds={warningSeconds}
            warned={warned ?? ownWarnings}
          />
        )}
        {error && <p>{error}</p>}
        {confirming && (
          <DialogFooter className="flex-col sm:flex-row">
            <Button
              ref={keepEditing}
              type="button"
              aria-describedby={`${titleId} ${warningId}`}
              aria-keyshortcuts="Alt+C"
              disabled={answering}
              onClick={() => setConfirming(false)}
            >
              Keep editing
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={busy}
              onClick={() => void answer(null)}
            >
              Cancel request
            </Button>
          </DialogFooter>
        )}
        <div hidden={confirming} className={confirming ? "hidden" : "grid gap-4"}>
          {(request.method === "input" || request.method === "editor") && (
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="request-text">Response</FieldLabel>
                {request.method === "input" ? (
                  <input
                    id="request-text"
                    className={nativeControl}
                    value={text}
                    placeholder={request.placeholder}
                    readOnly={answering}
                    onChange={(event) => {
                      const value = event.currentTarget.value;
                      setText(value);
                      onDraftChange?.({ text: value, option });
                    }}
                    onKeyDown={(event) => {
                      if (
                        event.key === "Enter" &&
                        !event.nativeEvent.isComposing &&
                        event.nativeEvent.keyCode !== 229
                      ) {
                        event.preventDefault();
                        void answer(text);
                      }
                    }}
                  />
                ) : (
                  <Textarea
                    id="request-text"
                    value={text}
                    readOnly={answering}
                    onChange={(event) => {
                      const value = event.currentTarget.value;
                      setText(value);
                      onDraftChange?.({ text: value, option });
                    }}
                  />
                )}
              </Field>
            </FieldGroup>
          )}
          {request.method === "select" && (
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="request-option">Option</FieldLabel>
                <select
                  id="request-option"
                  className={nativeControl}
                  disabled={answering}
                  value={option === undefined ? "" : String(option)}
                  onChange={(event) => {
                    const value = Number(event.currentTarget.value);
                    setOption(value);
                    onDraftChange?.({ text, option: value });
                  }}
                >
                  <option value="" disabled>
                    Choose an option
                  </option>
                  {request.options.map((item, index) => (
                    <option key={index} value={String(index)}>
                      {item}
                    </option>
                  ))}
                </select>
              </Field>
            </FieldGroup>
          )}
          {request.method === "project-trust" && (
            <div className="grid gap-2">
              <Button
                type="button"
                aria-keyshortcuts="Alt+T"
                data-shortcut="Alt+T"
                className="after:ml-2 after:text-muted-foreground after:content-[attr(data-shortcut)]"
                disabled={busy}
                onClick={() => void answer(true)}
              >
                Trust
              </Button>
              <Button
                type="button"
                variant="outline"
                aria-keyshortcuts="Alt+D"
                data-shortcut="Alt+D"
                className="after:ml-2 after:text-muted-foreground after:content-[attr(data-shortcut)]"
                disabled={busy}
                onClick={() => void answer(false)}
              >
                Don't trust
              </Button>
              <Button
                type="button"
                variant="outline"
                aria-keyshortcuts="Alt+O"
                data-shortcut="Alt+O"
                className="after:ml-2 after:text-muted-foreground after:content-[attr(data-shortcut)]"
                disabled={busy}
                onClick={() => void answer("trust-session")}
              >
                Trust this session only
              </Button>
              <Button
                type="button"
                variant="outline"
                aria-keyshortcuts="Alt+E"
                data-shortcut="Alt+E"
                className="after:ml-2 after:text-muted-foreground after:content-[attr(data-shortcut)]"
                disabled={busy}
                onClick={() => void answer("deny-session")}
              >
                Don't trust this session only
              </Button>
              {request.parent && (
                <Button
                  type="button"
                  variant="outline"
                  aria-keyshortcuts="Alt+P"
                  data-shortcut="Alt+P"
                  className="after:ml-2 after:text-muted-foreground after:content-[attr(data-shortcut)]"
                  disabled={busy}
                  onClick={() => void answer("trust-parent")}
                >
                  Trust parent folder
                </Button>
              )}
            </div>
          )}
          <DialogFooter className="flex-col sm:flex-row">
            <Button
              type="button"
              variant="outline"
              aria-keyshortcuts="Alt+H"
              data-shortcut="Alt+H"
              className="after:ml-2 after:text-muted-foreground after:content-[attr(data-shortcut)]"
              disabled={answering}
              onClick={onHandleLater}
            >
              Handle later
            </Button>
            <Button
              type="button"
              variant="outline"
              aria-keyshortcuts="Alt+C"
              disabled={busy}
              onClick={cancel}
            >
              Cancel
            </Button>
            {request.method === "confirm" && (
              <>
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void answer(false)}
                >
                  No
                </Button>
                <Button type="button" disabled={busy} onClick={() => void answer(true)}>
                  Yes
                </Button>
              </>
            )}
            {request.method === "select" && (
              <Button
                type="button"
                aria-keyshortcuts="Alt+S"
                disabled={busy || selected === undefined}
                onClick={() => {
                  if (selected !== undefined) void answer(selected);
                }}
              >
                Select
              </Button>
            )}
            {(request.method === "input" || request.method === "editor") && (
              <Button
                type="button"
                aria-keyshortcuts="Alt+S"
                disabled={busy}
                onClick={() => void answer(text)}
              >
                Submit
              </Button>
            )}
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  );
}
