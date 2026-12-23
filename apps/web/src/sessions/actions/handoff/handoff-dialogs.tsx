import { useLayoutEffect, useRef, useState, type Ref } from "react";
import type { HandoffDestination, HandoffResult } from "contracts";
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
import type { loadModels } from "../../../conversation/conversation";
import { useRetryFocus } from "../../../settings/use-retry-focus";
import { handoffThinkingLevels } from "./handoff-command";

type Catalog = Awaited<ReturnType<typeof loadModels>>["all"];
type Selection = HandoffDestination["continuation"];

function useDiscardConfirmation(active: boolean) {
  const [confirming, setConfirming] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);
  const opener = useRef<HTMLElement>(null);
  const previous = useRef(false);
  if (!active && confirming) setConfirming(false);
  useLayoutEffect(() => {
    if (confirming) title.current?.focus();
    else if (active && previous.current) {
      const current = document.activeElement;
      if (current === document.body || !current?.isConnected) opener.current?.focus();
    }
    previous.current = confirming;
  }, [active, confirming]);
  function request() {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setConfirming(true);
  }
  return { confirming, title, request, keep: () => setConfirming(false) };
}

function DiscardPrompt({
  title,
  heading,
  keep,
  discard,
}: {
  title: string;
  heading: Ref<HTMLHeadingElement>;
  keep: () => void;
  discard: () => void;
}) {
  return (
    <>
      <h3 ref={heading} tabIndex={-1}>
        {title}
      </h3>
      <DialogFooter>
        <Button type="button" aria-keyshortcuts="Alt+C" onClick={keep}>
          Keep editing
        </Button>
        <Button type="button" variant="destructive" onClick={discard}>
          Discard
        </Button>
      </DialogFooter>
    </>
  );
}

export type HandoffOptions = {
  writer?: "fresh" | "live";
  same: boolean;
  instructions: string;
  catalog?: Catalog;
  writerIndex: number;
  continuationIndex: number;
  thinking: Selection["thinkingLevel"];
  error?: string;
};

export function HandoffSetupDialog({
  value,
  initialInstructions,
  onChange,
  onClose,
  onStart,
  onRetry,
}: {
  value: HandoffOptions | null;
  initialInstructions: string;
  onChange: (patch: Partial<HandoffOptions>) => void;
  onClose: () => void;
  onStart: () => void;
  onRetry: () => void;
}) {
  const discard = useDiscardConfirmation(value !== null);
  const title = useRef<HTMLHeadingElement>(null);
  const keepRetryFocus = useRetryFocus(() => title.current);
  function requestClose() {
    if (discard.confirming) discard.keep();
    else if (value && value.instructions !== initialInstructions) discard.request();
    else onClose();
  }
  const canStart = Boolean(
    value?.writer &&
    value.catalog &&
    (value.writer !== "fresh" || value.catalog[value.writerIndex]) &&
    (value.same || value.catalog[value.continuationIndex]),
  );
  return (
    <Dialog open={value !== null} onOpenChange={(open) => !open && requestClose()}>
      <DialogContent initialFocus={title} showCloseButton={false}>
        <DialogHeader>
          <DialogTitle ref={title} tabIndex={-1}>
            Hand off conversation
          </DialogTitle>
          <DialogDescription>
            Conversation content is sent to the writer's provider. A fresh writer uses at most
            24,000 characters of current-context user and assistant text. It omits images, tool
            results, private reasoning and summaries, including older compacted content. The current
            agent can use tools; its writing turn and tool effects remain in the source. Sending and
            queueing are paused during live writing. Cancellation is best-effort and cannot undo
            provider calls or side effects.
          </DialogDescription>
        </DialogHeader>
        {discard.confirming && (
          <DiscardPrompt
            title="Discard edited handoff instructions?"
            heading={discard.title}
            keep={discard.keep}
            discard={() => {
              discard.keep();
              onClose();
            }}
          />
        )}
        {value && (
          <FieldGroup
            hidden={discard.confirming}
            className={discard.confirming ? "hidden" : undefined}
          >
            <Field>
              <FieldLabel htmlFor="handoff-writer">Writer</FieldLabel>
              <select
                id="handoff-writer"
                value={value.writer ?? ""}
                onChange={(event) => {
                  const writer = event.currentTarget.value;
                  if (writer === "fresh" || writer === "live") onChange({ writer });
                }}
              >
                <option value="" disabled>
                  Choose a writer
                </option>
                <option value="fresh">Fresh model</option>
                <option value="live">Current agent</option>
              </select>
            </Field>
            {value.writer === "fresh" && value.catalog && (
              <Field>
                <FieldLabel htmlFor="handoff-writer-model">Writer model</FieldLabel>
                <select
                  id="handoff-writer-model"
                  value={value.writerIndex}
                  onChange={(event) => onChange({ writerIndex: Number(event.currentTarget.value) })}
                >
                  <option value={-1} disabled>
                    Choose a model
                  </option>
                  {value.catalog.map((model, index) => (
                    <option key={`${model.provider}/${model.id}`} value={index}>
                      {model.name || model.id} ({model.provider}/{model.id})
                    </option>
                  ))}
                </select>
              </Field>
            )}
            <Field orientation="horizontal">
              <input
                id="handoff-same"
                type="checkbox"
                checked={value.same}
                onChange={(event) => onChange({ same: event.currentTarget.checked })}
              />
              <FieldLabel htmlFor="handoff-same">
                Keep source model and thinking for continuation
              </FieldLabel>
            </Field>
            {!value.same && value.catalog && (
              <>
                <Field>
                  <FieldLabel htmlFor="handoff-next-model">Continuation model</FieldLabel>
                  <select
                    id="handoff-next-model"
                    value={value.continuationIndex}
                    onChange={(event) =>
                      onChange({ continuationIndex: Number(event.currentTarget.value) })
                    }
                  >
                    <option value={-1} disabled>
                      Choose a model
                    </option>
                    {value.catalog.map((model, index) => (
                      <option key={`${model.provider}/${model.id}`} value={index}>
                        {model.name || model.id} ({model.provider}/{model.id})
                      </option>
                    ))}
                  </select>
                </Field>
                <Field>
                  <FieldLabel htmlFor="handoff-thinking">Continuation thinking</FieldLabel>
                  <select
                    id="handoff-thinking"
                    value={value.thinking}
                    onChange={(event) => {
                      const thinking = handoffThinkingLevels.find(
                        (level) => level === event.currentTarget.value,
                      );
                      if (thinking) onChange({ thinking });
                    }}
                  >
                    {handoffThinkingLevels.map((level) => (
                      <option key={level} value={level}>
                        {level}
                      </option>
                    ))}
                  </select>
                </Field>
              </>
            )}
            {value.same && <p>The continuation keeps the source model and thinking level.</p>}
            <Field>
              <FieldLabel htmlFor="handoff-instructions">Instructions (optional)</FieldLabel>
              <Textarea
                id="handoff-instructions"
                value={value.instructions}
                onChange={(event) => onChange({ instructions: event.currentTarget.value })}
              />
            </Field>
            {!value.catalog && !value.error && <p>Loading models...</p>}
            {value.error && <p>{value.error}</p>}
          </FieldGroup>
        )}
        <DialogFooter
          hidden={discard.confirming}
          className={discard.confirming ? "hidden" : undefined}
        >
          {value?.error && (
            <Button
              type="button"
              onClick={(event) => {
                keepRetryFocus(event.currentTarget);
                onRetry();
              }}
            >
              Retry loading models
            </Button>
          )}
          <Button type="button" aria-keyshortcuts="Alt+S" disabled={!canStart} onClick={onStart}>
            Generate handoff
          </Button>
          <Button type="button" variant="outline" aria-keyshortcuts="Alt+C" onClick={requestClose}>
            Cancel
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function HandoffReviewDialog({
  open,
  result,
  continuation,
  catalog,
  error,
  destinationCreated,
  onChange,
  onClose,
  onRetry,
  onDiscard,
  finalFocus,
}: {
  finalFocus?: () => HTMLElement | true;
  open: boolean;
  result: HandoffResult;
  continuation: Selection;
  catalog: Catalog;
  error?: string;
  destinationCreated: boolean;
  onChange: (result: HandoffResult, continuation: Selection) => void;
  onClose: () => void;
  onRetry: () => void;
  onDiscard: () => void;
}) {
  const discard = useDiscardConfirmation(open);
  const title = useRef<HTMLHeadingElement>(null);
  const modelIndex = catalog.findIndex(
    (model) => model.provider === continuation.provider && model.id === continuation.id,
  );
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) return;
        if (discard.confirming) discard.keep();
        else onClose();
      }}
    >
      <DialogContent initialFocus={title} finalFocus={finalFocus} showCloseButton={false}>
        <DialogHeader>
          <DialogTitle ref={title} tabIndex={-1}>
            Review handoff prompt
          </DialogTitle>
          <DialogDescription>
            The prompt is retained only while this app remains open. Retrying does not make another
            writer request.
          </DialogDescription>
        </DialogHeader>
        {discard.confirming && (
          <DiscardPrompt
            title="Discard the handoff prompt?"
            heading={discard.title}
            keep={discard.keep}
            discard={() => {
              discard.keep();
              onDiscard();
            }}
          />
        )}
        {error && !discard.confirming && <p>{error}</p>}
        {result.truncated && !discard.confirming && <p>The fresh transcript was truncated.</p>}
        <FieldGroup
          hidden={discard.confirming}
          className={discard.confirming ? "hidden" : undefined}
        >
          <Field>
            <FieldLabel htmlFor="handoff-retry-model">Continuation model</FieldLabel>
            <select
              id="handoff-retry-model"
              value={modelIndex}
              disabled={destinationCreated}
              onChange={(event) => {
                const model = catalog[Number(event.currentTarget.value)];
                if (model)
                  onChange(result, { ...continuation, provider: model.provider, id: model.id });
              }}
            >
              <option value={-1} disabled>
                Choose an available model
              </option>
              {catalog.map((model, index) => (
                <option key={`${model.provider}/${model.id}`} value={index}>
                  {model.name || model.id} ({model.provider}/{model.id})
                </option>
              ))}
            </select>
          </Field>
          <Field>
            <FieldLabel htmlFor="handoff-retry-thinking">Continuation thinking</FieldLabel>
            <select
              id="handoff-retry-thinking"
              value={continuation.thinkingLevel}
              disabled={destinationCreated}
              onChange={(event) => {
                const thinkingLevel = handoffThinkingLevels.find(
                  (level) => level === event.currentTarget.value,
                );
                if (thinkingLevel) onChange(result, { ...continuation, thinkingLevel });
              }}
            >
              {handoffThinkingLevels.map((level) => (
                <option key={level} value={level}>
                  {level}
                </option>
              ))}
            </select>
          </Field>
          <Field>
            <FieldLabel htmlFor="handoff-prompt">Handoff prompt</FieldLabel>
            <Textarea
              id="handoff-prompt"
              value={result.prompt}
              onChange={(event) =>
                onChange({ ...result, prompt: event.currentTarget.value }, continuation)
              }
            />
          </Field>
        </FieldGroup>
        <DialogFooter
          hidden={discard.confirming}
          className={discard.confirming ? "hidden" : undefined}
        >
          <Button
            type="button"
            aria-keyshortcuts="Alt+S"
            disabled={!result.prompt.trim() || (!destinationCreated && modelIndex < 0)}
            onClick={onRetry}
          >
            {destinationCreated ? "Retry saving draft" : "Retry session creation"}
          </Button>
          <Button type="button" variant="outline" onClick={onClose}>
            Close
          </Button>
          <Button type="button" variant="outline" onClick={discard.request}>
            Discard prompt
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
