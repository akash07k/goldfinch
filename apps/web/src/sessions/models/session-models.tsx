import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Ref,
} from "react";
import type { ConversationState, ThinkingSelection } from "contracts";
import { fuzzyFilter } from "@earendil-works/pi-tui/dist/fuzzy.js";
import { Button } from "@/components/ui/button";
import {
  Combobox,
  ComboboxCollection,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxGroup,
  ComboboxInput,
  ComboboxItem,
  ComboboxLabel,
  ComboboxList,
} from "@/components/ui/combobox";
import {
  cycleThinking,
  loadModels,
  selectModel,
  selectThinking,
} from "../../conversation/conversation";
import { announceForeground } from "../../feedback/foreground-announcement";
import { toastForeground } from "../../feedback/foreground-toast";
import { cancelIgnoredEscape } from "../../escape-key";
import { modalOpen } from "../session-shortcuts";
import { useSessionReferences } from "../session-references";

type Session = ConversationState["session"];
type Catalog = Awaited<ReturnType<typeof loadModels>>;
type Model = Catalog["all"][number];
export type SessionControls = {
  open: (sessionId: string, control: "model" | "thinking") => boolean;
  execute: (
    sessionId: string,
    control: "model" | "thinking",
    argument: string,
    canPresent: () => boolean,
  ) => Promise<void>;
};

function modelLabel(model: Model) {
  return `${model.name || model.id} (${model.provider}/${model.id})${model.label ? ` — ${model.label}` : ""}`;
}

function EmptyNotice({ message, open }: { message: string; open: boolean }) {
  useEffect(() => {
    if (open) announceForeground(message);
  }, [message, open]);
  return message;
}

// Selected so that typing replaces the current model label instead of extending it.
function focusAndSelect(input: HTMLInputElement | null) {
  input?.focus();
  input?.select();
}

function exactModel(models: Model[], text: string) {
  const search = text.toLowerCase();
  const raw = models.filter((model) => model.id.toLowerCase() === search);
  const providers = [...new Set(models.map((model) => model.provider))].sort(
    (a, b) => b.length - a.length,
  );
  const provider = providers.find((item) => {
    const prefix = item.trim().toLowerCase();
    const slash = search.indexOf("/", prefix.length);
    return (
      prefix &&
      slash !== -1 &&
      search.slice(0, slash).trim() === prefix &&
      search.slice(slash + 1).trim()
    );
  });
  if (provider) {
    const id = search.slice(search.indexOf("/", provider.trim().length) + 1).trim();
    const named =
      models.find((model) => model.provider === provider && model.id.toLowerCase() === id) ??
      raw.find((model) => model.provider === provider);
    if (named) return named;
  }
  return new Set(raw.map((model) => model.provider)).size === 1 ? raw[0] : undefined;
}

export function SessionModels({
  session,
  connected,
  controlRef,
}: {
  session: Session;
  connected: boolean;
  controlRef?: Ref<SessionControls>;
}) {
  const references = useSessionReferences();
  const [open, setOpen] = useState(false);
  const [thinkingOpen, setThinkingOpen] = useState(false);
  const [catalog, setCatalog] = useState<Catalog>();
  const [modelSearch, setModelSearch] = useState<string>();
  const [scope, setScope] = useState<"scoped" | "all">("all");
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const mounted = useRef(true);
  const pending = useRef(false);
  const modelInput = useRef<HTMLInputElement>(null);
  const thinkingInput = useRef<HTMLInputElement>(null);
  const scopeChosen = useRef(false);
  const prefetched = useRef<Catalog>(undefined);
  const available = Boolean(session && session.status === "ready" && connected);
  const sessionId = session?.sessionId;
  // Read after an await, where `available` from the earlier render may be stale.
  const availableNow = useRef(available);
  useLayoutEffect(() => {
    availableNow.current = available;
  }, [available]);
  // Otherwise a list that was open would reopen on its own after reconnecting.
  if (!available && (open || thinkingOpen)) {
    setOpen(false);
    setThinkingOpen(false);
    setModelSearch(undefined);
  }
  const selectedModelLabel = session?.model ? modelLabel(session.model) : "";
  const groups = useMemo(() => {
    const providers = new Map<string, Model[]>();
    for (const model of catalog?.[scope] ?? []) {
      const items = providers.get(model.provider) ?? [];
      items.push(model);
      providers.set(model.provider, items);
    }
    const query = modelSearch === selectedModelLabel ? "" : (modelSearch ?? "");
    return [...providers]
      .map(([value, models]) => {
        const sorted = models.toSorted((a, b) => (a.rank ?? 0) - (b.rank ?? 0));
        const items = fuzzyFilter(
          sorted,
          query,
          (model) =>
            `${model.provider} ${model.provider}/${model.id} ${model.name} ${model.label ?? ""}`,
          (model) => (model.rank ?? 0) * 5,
        );
        return { value, items };
      })
      .filter(({ items }) => items.length > 0);
  }, [catalog, scope, modelSearch, selectedModelLabel]);

  const changeOpen = useCallback(
    (next: boolean) => {
      if (next && !open) {
        setLoading(true);
        setCatalog(undefined);
        setError("");
        // "/model" has already loaded the list it opens with.
        if (!prefetched.current) announceForeground("Loading models.");
      }
      if (!next) setModelSearch(undefined);
      setOpen(next);
    },
    [open],
  );

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (!open || !sessionId || !available) return;
    let active = true;
    const loaded = prefetched.current;
    prefetched.current = undefined;
    void (loaded ? Promise.resolve(loaded) : loadModels(sessionId)).then(
      (models) => {
        if (!active) return;
        setCatalog(models);
        if (!models.scoped.length) {
          scopeChosen.current = false;
          setScope("all");
        } else if (!scopeChosen.current) {
          setScope("scoped");
        }
        setLoading(false);
      },
      (failure: unknown) => {
        if (!active) return;
        const message = failure instanceof Error ? failure.message : "Cannot load models.";
        setError(message);
        toastForeground(message, "error");
        setLoading(false);
      },
    );
    return () => {
      active = false;
    };
  }, [open, sessionId, available]);

  const change = useCallback(
    async (action: () => Promise<string | null>, describe: (value: string | null) => string) => {
      if (!available || !sessionId || pending.current) {
        announceForeground("Session controls are unavailable.");
        return;
      }
      pending.current = true;
      const label = references.capture(sessionId);
      setBusy(true);
      setError("");
      try {
        const message = describe(await action());
        if (mounted.current) announceForeground(message);
        else toastForeground(`Session ${label()}: ${message}`, "info");
      } catch (failure) {
        const message = failure instanceof Error ? failure.message : "Cannot update the session.";
        if (mounted.current) {
          setError(message);
          toastForeground(message, "error");
        } else toastForeground(`Session ${label()}: ${message}`, "error");
      } finally {
        pending.current = false;
        if (mounted.current) setBusy(false);
      }
    },
    [available, references, sessionId],
  );

  useImperativeHandle(
    controlRef,
    () => ({
      open(requestedSession, control) {
        if (!available || requestedSession !== sessionId || pending.current || modalOpen())
          return false;
        if (control === "model") {
          focusAndSelect(modelInput.current);
          changeOpen(true);
        } else {
          if (!session?.thinkingLevels?.length) return false;
          thinkingInput.current?.focus();
          setThinkingOpen(true);
        }
        return true;
      },
      async execute(requestedSession, control, argument, canPresent) {
        if (!available || requestedSession !== sessionId || pending.current || modalOpen())
          throw new Error("Session controls are unavailable.");
        pending.current = true;
        const label = references.capture(requestedSession);
        setBusy(true);
        try {
          if (control === "thinking") {
            const level = session?.thinkingLevels?.find(
              (item) => item.toLowerCase() === argument.toLowerCase(),
            );
            if (!level)
              throw new Error(
                `Unknown thinking level "${argument}". Available levels: ${session?.thinkingLevels?.join(", ") || "none"}.`,
              );
            try {
              const effective = await selectThinking({ sessionId: requestedSession, level });
              if (mounted.current) announceForeground(`Thinking level ${effective}.`);
              else toastForeground(`Session ${label()}: Thinking level ${effective}.`, "info");
            } catch (failure) {
              const detail = failure instanceof Error ? failure.message : "Cannot change thinking.";
              throw new Error(`${detail} Check the session setting before retrying.`);
            }
          } else {
            const models = await loadModels(requestedSession);
            if (!mounted.current || !availableNow.current || modalOpen())
              throw new Error("The session control is no longer available.");
            const model = exactModel(models.scoped.length ? models.scoped : models.all, argument);
            if (model) {
              try {
                await selectModel({
                  sessionId: requestedSession,
                  provider: model.provider,
                  id: model.id,
                });
                if (mounted.current) announceForeground(`Model ${modelLabel(model)}.`);
                else toastForeground(`Session ${label()}: Model ${modelLabel(model)}.`, "info");
              } catch (failure) {
                const detail =
                  failure instanceof Error ? failure.message : "Cannot change the model.";
                throw new Error(`${detail} Check the session setting before retrying.`);
              }
            } else {
              if (!canPresent())
                throw new Error("The draft changed before the model picker opened.");
              prefetched.current = models;
              modelInput.current?.focus();
              changeOpen(true);
              setModelSearch(argument);
            }
          }
        } finally {
          pending.current = false;
          if (mounted.current) setBusy(false);
        }
      },
    }),
    [available, changeOpen, references, session?.thinkingLevels, sessionId],
  );

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        event.repeat ||
        event.isComposing ||
        event.keyCode === 229 ||
        event.metaKey ||
        event.shiftKey ||
        modalOpen()
      )
        return;
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        target.id !== "conversation-draft" &&
        target.id !== "session-model" &&
        target.id !== "session-thinking" &&
        (target.matches("input, textarea, select") || target.isContentEditable)
      )
        return;
      const key = event.key.toLowerCase();
      const modelShortcut = event.ctrlKey && !event.altKey && key === "l";
      const thinkingShortcut = event.altKey && !event.ctrlKey && key === "t";
      if (!modelShortcut && !thinkingShortcut) return;
      event.preventDefault();
      if (!available || !sessionId || pending.current) {
        announceForeground("Session controls are unavailable.");
      } else if (modelShortcut) {
        focusAndSelect(modelInput.current);
        changeOpen(true);
      } else {
        void change(
          () => cycleThinking(sessionId),
          (level) =>
            level === null ? "Thinking is unsupported for this model." : `Thinking level ${level}.`,
        );
      }
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [available, change, changeOpen, sessionId]);

  if (!session) return null;
  return (
    <div>
      <Combobox
        items={groups}
        filteredItems={groups}
        value={session.model ?? null}
        inputValue={open ? (modelSearch ?? selectedModelLabel) : selectedModelLabel}
        onInputValueChange={setModelSearch}
        itemToStringLabel={modelLabel}
        isItemEqualToValue={(a, b) => a.provider === b.provider && a.id === b.id}
        autoHighlight
        readOnly={busy}
        open={open && available}
        onOpenChange={(next, details) => {
          if (!next && details.reason === "escape-key" && cancelIgnoredEscape(details)) return;
          changeOpen(next);
        }}
        onValueChange={(model: Model | null) => {
          if (!model || !sessionId) return;
          void change(
            async () => {
              await selectModel({ sessionId, provider: model.provider, id: model.id });
              return modelLabel(model);
            },
            (label) => `Model ${label}.`,
          );
        }}
      >
        <label htmlFor="session-model">Model</label>
        <ComboboxInput
          ref={modelInput}
          id="session-model"
          disabled={!available}
          showTrigger={false}
          aria-keyshortcuts="Control+L"
          placeholder="Search models"
          onClick={(event) => {
            if (event.currentTarget.value === selectedModelLabel) event.currentTarget.select();
          }}
        />
        <ComboboxContent>
          {loading && <p>Loading models...</p>}
          {!loading && !error && (
            <ComboboxEmpty role="none" aria-live="off">
              <EmptyNotice
                message={scope === "scoped" ? "No scoped models found." : "No models found."}
                open={open && available}
              />
            </ComboboxEmpty>
          )}
          <ComboboxList>
            {(group: { value: string; items: Model[] }) => (
              <ComboboxGroup key={group.value} items={group.items}>
                <ComboboxLabel>{group.value}</ComboboxLabel>
                <ComboboxCollection>
                  {(model: Model) => (
                    <ComboboxItem key={`${model.provider}/${model.id}`} value={model}>
                      {modelLabel(model)}
                    </ComboboxItem>
                  )}
                </ComboboxCollection>
              </ComboboxGroup>
            )}
          </ComboboxList>
        </ComboboxContent>
      </Combobox>
      {catalog && catalog.scoped.length > 0 && (
        <Button
          type="button"
          variant="ghost"
          onClick={() => {
            scopeChosen.current = true;
            setScope(scope === "scoped" ? "all" : "scoped");
          }}
        >
          {scope === "scoped" ? "Show all configured models" : "Show scoped models"}
        </Button>
      )}
      <Combobox
        items={session.thinkingLevels ?? []}
        value={session.thinkingLevel ?? null}
        autoHighlight
        readOnly={busy}
        open={thinkingOpen && available}
        onOpenChange={(next, details) => {
          if (!next && details.reason === "escape-key" && cancelIgnoredEscape(details)) return;
          setThinkingOpen(next);
        }}
        onValueChange={(selected) => {
          const level = session.thinkingLevels?.find((item) => item === selected);
          if (!level || !sessionId) return;
          void change(
            () => selectThinking({ sessionId, level }),
            (effective) => `Thinking level ${effective}.`,
          );
        }}
      >
        <label htmlFor="session-thinking">Thinking</label>
        <ComboboxInput
          ref={thinkingInput}
          id="session-thinking"
          disabled={!available || !session.thinkingLevels?.length}
          showTrigger={false}
          aria-keyshortcuts="Alt+T"
          placeholder={session.thinkingLevels?.length ? "Select thinking level" : "Unavailable"}
        />
        <ComboboxContent>
          <ComboboxEmpty role="none" aria-live="off">
            <EmptyNotice message="No thinking levels found." open={thinkingOpen && available} />
          </ComboboxEmpty>
          <ComboboxList>
            {(level: ThinkingSelection["level"]) => (
              <ComboboxItem key={level} value={level}>
                {level}
              </ComboboxItem>
            )}
          </ComboboxList>
        </ComboboxContent>
      </Combobox>
      {error && <p>{error}</p>}
    </div>
  );
}
