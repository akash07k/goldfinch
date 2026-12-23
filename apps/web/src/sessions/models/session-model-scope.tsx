import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldGroup, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { loadModels, setModelScope } from "../../conversation/conversation";
import { announceForeground } from "../../feedback/foreground-announcement";
import { toastForeground } from "../../feedback/foreground-toast";
import { isQuitDraftPaused, registerQuitDraft } from "../../platform/quit-draft";
import { modalOpen } from "../session-shortcuts";
import { useSessionReferences } from "../session-references";

type Catalog = Awaited<ReturnType<typeof loadModels>>;
type Scope = { sessionId: string; catalog: Catalog; selected: string[] };
export type SessionModelScopeControl = {
  show: (
    sessionId: string,
    argument: string | undefined,
    canPresent: () => boolean,
  ) => boolean | Promise<void>;
};

function modelKey(model: Catalog["all"][number]) {
  return `${model.provider}\0${model.id}`;
}

function matchesSearch(model: Catalog["all"][number], search: string) {
  return `${model.name} ${model.provider}/${model.id} ${model.label ?? ""}`
    .toLowerCase()
    .includes(search.toLowerCase().trim());
}

export function SessionModelScope({
  sessionId,
  controlRef,
}: {
  sessionId: string | undefined;
  controlRef: Ref<SessionModelScopeControl>;
}) {
  const references = useSessionReferences();
  const [scope, setScope] = useState<Scope | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const pending = useRef(false);
  const mounted = useRef(false);
  const currentSession = useRef(sessionId);
  const returnFocus = useRef<HTMLElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const searched = useRef(false);
  const open = scope !== null && scope.sessionId === sessionId;
  const matchCount = scope?.catalog.all.filter((model) => matchesSearch(model, search)).length ?? 0;

  useLayoutEffect(() => {
    currentSession.current = sessionId;
  }, [sessionId]);

  useEffect(() => {
    if (!open || !searched.current) return;
    const timer = window.setTimeout(() => {
      const models = `${matchCount} ${matchCount === 1 ? "model" : "models"}`;
      announceForeground(
        !search.trim()
          ? `Search cleared. ${models}.`
          : matchCount
            ? `${models} found.`
            : "No matching models.",
      );
    }, 500);
    return () => window.clearTimeout(timer);
  }, [open, search, matchCount]);

  useLayoutEffect(() => {
    mounted.current = true;
    const unregister = registerQuitDraft({
      async prepare() {
        if (pending.current) throw new Error("Wait for the model scope change to finish.");
      },
      async settle() {
        if (pending.current) throw new Error("Wait for the model scope change to finish.");
      },
    });
    return () => {
      mounted.current = false;
      unregister();
    };
  }, []);

  useImperativeHandle(controlRef, () => ({
    show(id, argument, canPresent) {
      if (argument) return Promise.reject(new Error("/scoped-models takes no arguments."));
      if (id !== sessionId || !canPresent() || modalOpen() || pending.current) return false;
      returnFocus.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      return (async () => {
        const catalog = await loadModels(id);
        if (currentSession.current !== id || !canPresent() || modalOpen())
          throw new Error("The conversation or draft changed.");
        const available = new Set(catalog.all.map(modelKey));
        const selected = (catalog.scoped.length ? catalog.scoped : catalog.all)
          .map(modelKey)
          .filter((key) => available.has(key));
        setError("");
        setSearch("");
        searched.current = false;
        setScope({ sessionId: id, catalog, selected });
      })();
    },
  }));

  function close() {
    if (pending.current) return;
    setScope(null);
    announceForeground(
      error ? "Model scope change could not be confirmed." : "Model scope closed.",
    );
  }

  async function apply(persist: boolean) {
    if (!scope || pending.current || scope.sessionId !== sessionId) return;
    if (isQuitDraftPaused()) {
      announceForeground("Quit is in progress.");
      return;
    }
    const models = scope.selected.flatMap((key) => {
      const model = scope.catalog.all.find((item) => modelKey(item) === key);
      return model ? [{ provider: model.provider, id: model.id }] : [];
    });
    if (scope.catalog.all.length && !models.length) return;
    pending.current = true;
    const label = references.capture(scope.sessionId);
    setBusy(true);
    setError("");
    try {
      await setModelScope({
        sessionId: scope.sessionId,
        models: models.length === scope.catalog.all.length ? null : models,
        persist,
      });
      const message = persist
        ? "Model scope applied and saved to Pi's shared settings."
        : "Model scope applied to this session.";
      if (mounted.current && currentSession.current === scope.sessionId) {
        setScope(null);
        announceForeground(message);
      } else {
        toastForeground(`Session ${label()}: ${message}`, "success");
      }
    } catch (failure) {
      const detail = failure instanceof Error ? failure.message : "Cannot change the model scope.";
      const message = `${detail} Close and reopen model scope to check before retrying.`;
      if (mounted.current && currentSession.current === scope.sessionId) {
        setError(message);
        toastForeground(message, "error");
      } else toastForeground(`Session ${label()}: ${message}`, "error");
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !next && close()}>
      <DialogContent initialFocus={title} finalFocus={returnFocus} showCloseButton={false}>
        <DialogHeader>
          <DialogTitle ref={title} tabIndex={-1}>
            Model scope
          </DialogTitle>
          <DialogDescription>
            Choose models for this session. Saving replaces Pi's shared model scope for future
            sessions; project settings can override it, and unavailable models are removed.
          </DialogDescription>
        </DialogHeader>
        {scope && (
          <>
            <p>
              {scope.selected.length} of {scope.catalog.all.length} available models selected.
            </p>
            {scope.catalog.all.length > 0 && scope.selected.length === 0 && (
              <p>Select at least one model.</p>
            )}
            {scope.catalog.scoped.some(
              (model) => !scope.catalog.all.some((item) => modelKey(item) === modelKey(model)),
            ) && <p>Some scoped models are unavailable and will not be included.</p>}
            <Field>
              <FieldLabel htmlFor="scope-search">Search models</FieldLabel>
              <Input
                id="scope-search"
                value={search}
                onChange={(event) => {
                  searched.current = true;
                  setSearch(event.currentTarget.value);
                }}
              />
            </Field>
            {scope.catalog.all.length > 0 && matchCount === 0 && <p>No matching models.</p>}
            <FieldSet disabled={busy || Boolean(error)}>
              <FieldLegend>Available models</FieldLegend>
              <FieldGroup data-slot="checkbox-group" className="max-h-80 overflow-y-auto">
                {scope.catalog.all.map((model, index) => {
                  if (!matchesSearch(model, search)) return null;
                  const key = modelKey(model);
                  return (
                    <Field key={key} orientation="horizontal">
                      <input
                        id={`scope-model-${index}`}
                        type="checkbox"
                        checked={scope.selected.includes(key)}
                        onChange={(event) => {
                          if (!event.currentTarget.checked && scope.selected.length === 1)
                            announceForeground("Select at least one model.");
                          setScope({
                            ...scope,
                            selected: event.currentTarget.checked
                              ? [...scope.selected, key]
                              : scope.selected.filter((item) => item !== key),
                          });
                        }}
                      />
                      <FieldLabel htmlFor={`scope-model-${index}`}>
                        {model.name || model.id} ({model.provider}/{model.id})
                        {model.label ? ` — ${model.label}` : ""}
                      </FieldLabel>
                    </Field>
                  );
                })}
              </FieldGroup>
            </FieldSet>
            {error && <p>{error}</p>}
          </>
        )}
        <DialogFooter>
          <Button
            type="button"
            aria-keyshortcuts="Alt+S"
            disabled={
              busy || Boolean(error) || Boolean(scope?.catalog.all.length && !scope.selected.length)
            }
            onClick={() => void apply(false)}
          >
            Apply to session
          </Button>
          <Button
            type="button"
            disabled={
              busy || Boolean(error) || Boolean(scope?.catalog.all.length && !scope.selected.length)
            }
            onClick={() => void apply(true)}
          >
            Save to Pi settings
          </Button>
          <Button type="button" aria-keyshortcuts="Alt+C" disabled={busy} onClick={close}>
            Cancel
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
