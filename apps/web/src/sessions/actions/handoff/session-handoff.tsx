import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type Ref,
  type RefObject,
} from "react";
import type {
  ConversationState,
  HandoffDestination,
  HandoffResult,
  OpenConversation,
  SessionBranchResult,
} from "contracts";
import { Button } from "@/components/ui/button";
import { handleActionShortcut } from "../../../action-shortcuts";
import {
  cancelHandoff,
  createHandoffDestination,
  generateHandoff,
  loadModels,
} from "../../../conversation/conversation";
import { announceForeground } from "../../../feedback/foreground-announcement";
import { toastForeground } from "../../../feedback/foreground-toast";
import { HttpError } from "../../../platform/http";
import { registerQuitDraft } from "../../../platform/quit-draft";
import { useBrowserLeaveWarning } from "../../../platform/use-browser-leave-warning";
import { handoffThinkingLevels, parseHandoffCommand } from "./handoff-command";
import { HandoffReviewDialog, HandoffSetupDialog, type HandoffOptions } from "./handoff-dialogs";
import { modalOpen } from "../../session-shortcuts";
import { useRetryFocus } from "../../../settings/use-retry-focus";
import { useFrontendDrafts } from "../../../composer/draft/frontend-drafts";
import { useSessionReferences } from "../../session-references";

type Selection = HandoffDestination["continuation"];
type CreatedDestination = Extract<SessionBranchResult, { status: "created" }>;
type Setup = HandoffOptions & {
  sessionId: string;
  sessionLabel: () => string;
  generation: number;
  canPresent: () => boolean;
  initialInstructions: string;
};
type Job = {
  setup: Setup;
  phase: "generating" | "saving" | "review";
  result?: HandoffResult;
  continuation?: Selection;
  destination?: CreatedDestination;
  error?: string;
};
export type SessionHandoffControl = {
  show: (
    id: string,
    argument: string | undefined,
    canPresent: () => boolean,
  ) => boolean | Promise<void>;
};

export function SessionHandoff({
  session,
  controlRef,
  generation,
  isDraftMounted,
  switchSession,
}: {
  session: ConversationState["session"];
  controlRef: Ref<SessionHandoffControl>;
  generation: RefObject<number>;
  isDraftMounted: (sessionFile: string) => boolean;
  switchSession: (target: OpenConversation) => Promise<boolean>;
}) {
  const [setup, setSetup] = useState<Setup | null>(null);
  const [job, setJob] = useState<Job | null>(null);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [canceling, setCanceling] = useState(false);
  const currentJob = useRef<Job | null>(null);
  const setupToken = useRef(0);
  const mounted = useRef(true);
  const currentSession = useRef(session?.sessionId);
  // Instructions of a failed or canceled generation, by source session, for the next setup.
  const keptInstructions = useRef(new Map<string, string>());
  const references = useSessionReferences();
  const { store, error: storageError } = useFrontendDrafts();
  const keepCancelFocus = useRetryFocus(() => document.getElementById("conversation-draft"));
  useEffect(() => {
    mounted.current = true;
    const token = setupToken;
    return () => {
      mounted.current = false;
      token.current++;
    };
  }, []);
  useLayoutEffect(() => {
    currentSession.current = session?.sessionId;
  }, [session?.sessionId]);
  // The generated prompt exists only here until its draft is saved.
  useLayoutEffect(() => {
    async function check() {
      if (currentJob.current)
        throw new Error("Finish, cancel or discard the handoff before quitting.");
    }
    return registerQuitDraft({ prepare: check, settle: check });
  }, []);
  useBrowserLeaveWarning(job !== null);

  function updateJob(next: Job | null) {
    currentJob.current = next;
    if (mounted.current) setJob(next);
  }
  function closeSetup() {
    setupToken.current++;
    setSetup(null);
  }
  const closeStaleSetup = useCallback((error?: string) => {
    setupToken.current++;
    setSetup(null);
    toastForeground(
      `Handoff setup closed because the conversation or draft changed.${error ? ` ${error}` : ""}`,
      error ? "error" : "info",
    );
  }, []);
  useEffect(() => {
    if (
      setup &&
      (setup.sessionId !== session?.sessionId || setup.generation !== generation.current)
    )
      // oxlint-disable-next-line react/set-state-in-effect -- Close and announce stale handoff setup.
      closeStaleSetup();
  }, [setup, session?.sessionId, generation, generation.current, closeStaleSetup]);
  function sameOwner(owner: Setup) {
    return (
      mounted.current &&
      currentSession.current === owner.sessionId &&
      generation.current === owner.generation &&
      owner.canPresent()
    );
  }

  function loadSetup(owner: Setup) {
    if (!sameOwner(owner)) {
      closeStaleSetup();
      return;
    }
    const token = ++setupToken.current;
    const sourceModel = session?.model;
    setSetup((current) => current && { ...current, error: undefined });
    announceForeground("Loading handoff models.");
    void loadModels(owner.sessionId).then(
      ({ all }) => {
        if (!mounted.current || token !== setupToken.current) return;
        if (!sameOwner(owner)) {
          closeStaleSetup();
          return;
        }
        const index = all.findIndex(
          (model) => model.provider === sourceModel?.provider && model.id === sourceModel.id,
        );
        setSetup(
          (current) =>
            current && { ...current, catalog: all, writerIndex: index, continuationIndex: index },
        );
        announceForeground("Handoff models loaded.");
      },
      (failure: unknown) => {
        if (!mounted.current || token !== setupToken.current) return;
        const error = failure instanceof Error ? failure.message : "Cannot load models.";
        if (!sameOwner(owner)) {
          closeStaleSetup(`Cannot load handoff models: ${error}`);
          return;
        }
        setSetup((current) => current && { ...current, error });
        toastForeground(error, "error");
      },
    );
  }

  useImperativeHandle(controlRef, () => ({
    show(id, argument, canPresent) {
      const options = parseHandoffCommand(argument);
      if (currentJob.current)
        return Promise.reject(new Error("Finish or discard the current handoff first."));
      if (!session || id !== session.sessionId || !canPresent() || modalOpen()) return false;
      const initial: Setup = {
        sessionId: id,
        sessionLabel: references.capture(id),
        generation: generation.current,
        canPresent,
        ...options,
        instructions: options.instructions || (keptInstructions.current.get(id) ?? ""),
        initialInstructions: options.instructions,
        writerIndex: -1,
        continuationIndex: -1,
        thinking: handoffThinkingLevels.find((level) => level === session.thinkingLevel) ?? "off",
      };
      setSetup(initial);
      loadSetup(initial);
      return true;
    },
  }));

  async function save(pending: Job, result: HandoffResult, continuation: Selection) {
    updateJob({ ...pending, phase: "saving", result, continuation, error: undefined });
    if (sameOwner(pending.setup)) announceForeground("Preparing handoff session.");
    let destination = pending.destination;
    try {
      if (!destination) {
        const created = await createHandoffDestination({
          sessionId: result.sessionId,
          continuation,
        });
        if (created.status === "cancelled")
          throw new Error("Session creation was canceled by an extension.");
        destination = created;
      }
      if (!mounted.current) return;
      if (!store) throw new Error(storageError ?? "Local draft storage is unavailable.");
      if (isDraftMounted(destination.sessionFile))
        throw new Error("The destination editor is already open.");
      store.saveNew({
        cwd: destination.cwd,
        sessionFile: destination.sessionFile,
        persistence: "uncertain",
        draft: result.prompt,
      });
    } catch (failure) {
      if (!mounted.current) return;
      const detail =
        failure instanceof Error ? failure.message : "Cannot create handoff destination.";
      updateJob({
        ...pending,
        phase: "review",
        result,
        continuation,
        destination,
        error: destination
          ? `Session created, but the draft could not be saved locally: ${detail}`
          : `${detail} Check session controls before retrying; a session may already exist.`,
      });
      if (sameOwner(pending.setup))
        toastForeground(
          destination
            ? "Handoff draft could not be saved. Review or retry the retained prompt."
            : "Handoff destination failed. Review or retry the retained prompt.",
          "error",
        );
      else
        toastForeground(
          `Handoff from session ${pending.setup.sessionLabel()} needs review.`,
          "error",
        );
      return;
    }
    updateJob(null);
    setReviewOpen(false);
    const truncated = result.truncated ? " The fresh transcript was truncated." : "";
    if (sameOwner(pending.setup) && !modalOpen()) {
      let opened: boolean;
      try {
        opened = await switchSession({
          cwd: destination.cwd,
          sessionFile: destination.sessionFile,
        });
      } catch (failure) {
        const detail = failure instanceof Error ? failure.message : String(failure);
        toastForeground(`Handoff saved, but could not be opened: ${detail}`, "error");
        return;
      }
      if (opened) {
        announceForeground(`Handoff opened as an unsent draft.${truncated}`);
        return;
      }
      toastForeground(
        `Handoff saved in a background session, but could not be opened.${truncated}`,
        "error",
      );
      return;
    }
    toastForeground(`Handoff saved in a background session.${truncated}`, "info");
  }

  function start(owner: Setup) {
    if (!sameOwner(owner)) {
      closeStaleSetup();
      return;
    }
    if (!owner.catalog || !owner.writer || currentJob.current) return;
    const writerModel = owner.catalog[owner.writerIndex];
    const nextModel = owner.catalog[owner.continuationIndex];
    if ((owner.writer === "fresh" && !writerModel) || (!owner.same && !nextModel)) return;
    const pending: Job = { setup: owner, phase: "generating" };
    updateJob(pending);
    closeSetup();
    keptInstructions.current.delete(owner.sessionId);
    announceForeground("Waiting for the conversation and queued messages before handoff.");
    void generateHandoff({
      sessionId: owner.sessionId,
      writer:
        owner.writer === "live"
          ? { kind: "live" }
          : {
              kind: "fresh",
              provider: writerModel.provider,
              id: writerModel.id,
            },
      instructions: owner.instructions,
    }).then(
      (result) => {
        const continuation = owner.same
          ? result.sourceSelection
          : {
              provider: nextModel.provider,
              id: nextModel.id,
              thinkingLevel: owner.thinking,
            };
        void save(pending, result, continuation);
      },
      (failure: unknown) => {
        updateJob(null);
        const detail = failure instanceof Error ? failure.message : "Cannot generate handoff.";
        let message =
          failure instanceof HttpError && (failure.status === 400 || failure.status === 409)
            ? detail
            : `${detail} Handoff outcome is uncertain; generation may have continued without returning its prompt. Check the conversation before trying again.`;
        if (owner.instructions.trim()) {
          keptInstructions.current.set(owner.sessionId, owner.instructions);
          message += " Your instructions are kept for the next /handoff.";
        }
        if (sameOwner(owner)) toastForeground(message, "error");
        else toastForeground(`Handoff in session ${owner.sessionLabel()}: ${message}`, "error");
      },
    );
  }

  const visibleSetup =
    setup && setup.sessionId === session?.sessionId && setup.generation === generation.current
      ? setup
      : null;
  return (
    <>
      {job && (
        <div
          data-action-shortcuts
          onKeyDown={(event) => handleActionShortcut(event.nativeEvent, event.currentTarget)}
        >
          <p>
            Handoff from session {job.setup.sessionLabel()}:{" "}
            {job.phase === "generating"
              ? "Handoff generation in progress."
              : job.phase === "saving"
                ? "Preparing handoff session."
                : "Handoff prompt needs review."}
          </p>
          {job.phase === "generating" && (
            <Button
              type="button"
              aria-keyshortcuts="Alt+C"
              disabled={canceling}
              onFocus={(event) => keepCancelFocus(event.currentTarget)}
              onClick={() => {
                setCanceling(true);
                void cancelHandoff(job.setup.sessionId)
                  .then(() => {
                    if (currentJob.current !== job) return;
                    const message = "Handoff cancellation requested.";
                    if (sameOwner(job.setup)) announceForeground(message);
                    else toastForeground(`${message} Session: ${job.setup.sessionLabel()}`, "info");
                  })
                  .catch((failure: unknown) => {
                    toastForeground(
                      failure instanceof Error ? failure.message : "Cannot cancel handoff.",
                      "error",
                    );
                  })
                  .finally(() => {
                    if (mounted.current) setCanceling(false);
                  });
              }}
            >
              Cancel handoff
            </Button>
          )}
          {job.phase === "review" && (
            <Button type="button" onClick={() => setReviewOpen(true)}>
              Review handoff prompt
            </Button>
          )}
        </div>
      )}
      <HandoffSetupDialog
        value={visibleSetup}
        initialInstructions={visibleSetup?.initialInstructions ?? ""}
        onClose={() => {
          if (visibleSetup) keptInstructions.current.delete(visibleSetup.sessionId);
          closeSetup();
        }}
        onRetry={() => {
          if (visibleSetup) loadSetup(visibleSetup);
        }}
        onStart={() => {
          if (visibleSetup) start(visibleSetup);
        }}
        onChange={(patch) => setSetup((current) => current && { ...current, ...patch })}
      />
      {job?.result && job.continuation && (
        <HandoffReviewDialog
          open={reviewOpen && job.phase === "review"}
          result={job.result}
          continuation={job.continuation}
          catalog={job.setup.catalog ?? []}
          error={job.error}
          destinationCreated={Boolean(job.destination)}
          // Retry and discard remove the Review button that would otherwise regain focus.
          finalFocus={() =>
            currentJob.current?.phase === "review"
              ? true
              : (document.getElementById("conversation-draft") ?? true)
          }
          onChange={(result, continuation) => updateJob({ ...job, result, continuation })}
          onClose={() => setReviewOpen(false)}
          onRetry={() => {
            setReviewOpen(false);
            if (job.result && job.continuation) void save(job, job.result, job.continuation);
          }}
          onDiscard={() => {
            updateJob(null);
            setReviewOpen(false);
          }}
        />
      )}
    </>
  );
}
