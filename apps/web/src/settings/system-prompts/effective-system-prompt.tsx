import { useLayoutEffect, useRef, useState } from "react";
import type { EffectiveSystemPrompt } from "contracts";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { announceForeground } from "../../feedback/foreground-announcement";
import { toastForeground } from "../../feedback/foreground-toast";
import { toastFrontend } from "../../feedback/frontend-toast";
import { writeClipboardText } from "../../platform/clipboard";
import { useSessionReferences } from "../../sessions/session-references";
import { loadEffectiveSystemPrompt } from "./system-prompt-api";

function PromptSnapshot({ sessionId }: { sessionId: string }) {
  const references = useSessionReferences();
  const [snapshot, setSnapshot] = useState<EffectiveSystemPrompt>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [copyError, setCopyError] = useState("");
  const generation = useRef(0);
  const trigger = useRef<HTMLButtonElement>(null);
  const details = useRef<HTMLParagraphElement>(null);
  const focusSnapshot = useRef(false);

  useLayoutEffect(
    () => () => {
      generation.current++;
    },
    [],
  );
  useLayoutEffect(() => {
    if (!focusSnapshot.current) return;
    focusSnapshot.current = false;
    const focused = document.activeElement;
    if (
      document.hasFocus() &&
      (focused === trigger.current ||
        focused === document.body ||
        focused === trigger.current?.closest('[role="dialog"]') ||
        !focused?.isConnected)
    )
      details.current?.focus();
  }, [snapshot]);

  async function load() {
    const request = ++generation.current;
    const fromTrigger = document.activeElement === trigger.current;
    announceForeground("Loading current system prompt.");
    setLoading(true);
    setError("");
    try {
      const result = await loadEffectiveSystemPrompt(sessionId);
      if (request === generation.current) {
        focusSnapshot.current = fromTrigger;
        setSnapshot(result);
      }
    } catch {
      if (request !== generation.current) return;
      const message = "Cannot read the current system prompt. Check the conversation and retry.";
      setError(message);
      toastForeground(message, "error");
    } finally {
      if (request === generation.current) setLoading(false);
    }
  }

  async function copy() {
    if (!snapshot) return;
    setCopyError("");
    try {
      if (!(await writeClipboardText(snapshot.text))) return;
      toastForeground("System prompt copied.", "success");
    } catch {
      const message = "Cannot copy the system prompt. Copy it manually.";
      setCopyError(message);
      toastFrontend(message, "error");
    }
  }

  const sessionLabel = snapshot && references.capture(snapshot.sessionId)();

  return (
    <>
      <Button
        ref={trigger}
        type="button"
        variant="outline"
        disabled={loading}
        onClick={() => void load()}
      >
        {snapshot ? "Refresh current system prompt" : "Show current system prompt"}
      </Button>
      {loading && <p>Loading current system prompt...</p>}
      {error && <p>{error}</p>}
      {snapshot && (
        <>
          <p ref={details} tabIndex={-1}>
            Conversation{" "}
            {sessionLabel === "Unavailable session" ? snapshot.sessionId : sessionLabel}; snapshot
            taken{" "}
            <time dateTime={new Date(snapshot.readAt).toISOString()}>
              {new Date(snapshot.readAt).toLocaleString()}
            </time>
            . Changes after this time and provider-specific transformations may alter the request.
          </p>
          <Field>
            <FieldLabel htmlFor="effective-system-prompt">
              Current system prompt snapshot
            </FieldLabel>
            <Textarea
              id="effective-system-prompt"
              value={snapshot.text}
              readOnly
              rows={12}
              className="max-h-96 overflow-auto"
            />
          </Field>
          <Button type="button" variant="outline" onClick={() => void copy()}>
            Copy system prompt
          </Button>
          {copyError && <p>{copyError}</p>}
        </>
      )}
    </>
  );
}

export function EffectiveSystemPromptView({
  sessionId,
  available,
}: {
  sessionId?: string;
  available: boolean;
}) {
  return (
    <div>
      <h3>Current effective system prompt</h3>
      <p>The prompt can include private project instructions, paths, and skills.</p>
      {!sessionId ? (
        <p>Open a conversation to view its current system prompt.</p>
      ) : !available ? (
        <p>The selected conversation is unavailable. Reopen it and try again.</p>
      ) : (
        <PromptSnapshot key={sessionId} sessionId={sessionId} />
      )}
    </div>
  );
}
