import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from "react";
import { Toolbar } from "@base-ui/react/toolbar";
import {
  resolveFeedbackSettings,
  type FeedbackSettings,
  type ProviderSetupAction,
  type ProviderSetupState,
} from "contracts";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { isForeground } from "../../feedback/foreground-announcement";
import { toastForeground } from "../../feedback/foreground-toast";
import { HttpError, isRemoteMode } from "../../platform/http";
import { hasDesktop, openProviderUrl, providerFeedbackPresented } from "../../platform/platform";
import { modalOpen } from "../../sessions/session-shortcuts";
import { ProviderOverview } from "./configured-providers";
import { loadProviderSetup, sendProviderAction } from "./provider-api";
import { useProviderDismissal } from "./provider-dismissal";
import {
  ProviderEditor,
  type ProviderEditorControl,
  type ProviderEditorStart,
} from "./editor/provider-editor";
import { ProviderOperation } from "./provider-operation";
import { ProviderRefreshButton } from "./provider-refresh-button";
import { ProviderSelection } from "./provider-selection";
import { useInitialProvider } from "./provider-selection-state";
import { hasStoredCredential } from "./provider-status";

type DeliveredProviderError = { id: string; provider: string; message: string };

let acknowledgement = Promise.resolve(true);
let presentedOutcome = "";

function acknowledgeOutcome(id: string) {
  const request = sendProviderAction({ type: "acknowledge", id }).then(
    () => {
      if (presentedOutcome === id) presentedOutcome = "";
      return true;
    },
    () => false,
  );
  acknowledgement = request;
  return request;
}

function ProviderContents({
  initialProvider,
  initialAdd,
  feedback,
  controlRef,
  closeDialog,
}: {
  initialProvider: string;
  initialAdd: boolean;
  feedback?: FeedbackSettings;
  controlRef: Ref<{ dismiss: (reason: "escape" | "close" | "other") => void }>;
  closeDialog: () => void;
}) {
  const [state, setState] = useState<ProviderSetupState>();
  const [selected, setSelected, selectionMessage] = useInitialProvider(initialProvider, state);
  const [loadingError, setLoadingError] = useState("");
  const [actionError, setActionError] = useState("");
  const [adding, setAdding] = useState(initialAdd);
  const [deliveredError, setDeliveredError] = useState<DeliveredProviderError>();
  const [busy, setBusy] = useState(false);
  const [refreshBusy, setRefreshBusy] = useState(false);
  const [editorProvider, setEditorProvider] = useState<string | null>(null);
  const [editorStart, setEditorStart] = useState<ProviderEditorStart>("overview");
  const pending = useRef(false);
  const generation = useRef(0);
  const alive = useRef(true);
  const promptArea = useRef<HTMLDivElement>(null);
  const noticeArea = useRef<HTMLDivElement>(null);
  const methods = useRef<HTMLDivElement>(null);
  const editorArea = useRef<HTMLDivElement>(null);
  const editor = useRef<ProviderEditorControl>(null);
  const editorButton = useRef<HTMLButtonElement>(null);
  const editorOpener = useRef<HTMLButtonElement>(null);
  const selection = useRef<HTMLSelectElement>(null);
  const overviewHeading = useRef<HTMLHeadingElement>(null);
  const overviewOpener = useRef<{ provider: string } | "add" | null>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const pendingFocus = useRef<"selection" | "cancel" | "editor" | "overview" | "edit" | null>(null);
  const acknowledged = useRef("");
  const observedFlow = useRef("");
  const loadFailed = useRef(false);
  const deliveryCheckFailed = useRef(false);
  const nativeFeedback = hasDesktop() && !isRemoteMode();

  function reportActionError(message: string) {
    setActionError(message);
    toastForeground(message, "error");
  }

  function acknowledgePresented(id: string) {
    if (acknowledged.current === id) return;
    acknowledged.current = id;
    presentedOutcome = id;
    void acknowledgeOutcome(id).then((success) => {
      if (!success && alive.current) reportActionError("Cannot acknowledge the provider outcome.");
    });
  }

  async function refresh() {
    const request = ++generation.current;
    try {
      let next = await loadProviderSetup();
      let delivered = false;
      if (next.flow && next.flow.status !== "working" && nativeFeedback) {
        try {
          delivered = await providerFeedbackPresented(next.flow.id);
          deliveryCheckFailed.current = false;
        } catch {
          if (alive.current && request === generation.current) {
            const message = "Cannot check provider feedback delivery. The outcome remains visible.";
            setActionError(message);
            if (!deliveryCheckFailed.current)
              deliveryCheckFailed.current = toastForeground(message, "error");
          }
        }
      }
      if (alive.current && request === generation.current) {
        if (next.flow?.status === "working") setDeliveredError(undefined);
        if (delivered && next.flow && next.flow.status !== "working") {
          const outcome = next.flow;
          if (outcome.message) {
            setSelected(outcome.provider);
            setDeliveredError({
              id: outcome.id,
              provider: outcome.provider,
              message: outcome.message,
            });
          } else acknowledgePresented(outcome.id);
          next = { ...next, flow: null };
        }
        if (
          next.flow &&
          next.flow.id !== observedFlow.current &&
          next.flow.id !== acknowledged.current &&
          next.flow.id !== presentedOutcome
        ) {
          observedFlow.current = next.flow.id;
          setSelected(next.flow.provider);
        }
        const promptRemoved =
          promptArea.current?.contains(document.activeElement) &&
          promptArea.current.dataset.promptId !== next.flow?.prompt?.id;
        const cancelRemoved =
          cancel.current === document.activeElement && next.flow?.status !== "working";
        const noticeRemoved =
          noticeArea.current?.contains(document.activeElement) && next.flow?.status !== "working";
        const methodsRemoved =
          methods.current?.contains(document.activeElement) && next.flow?.status === "working";
        const credentialProvider = document.activeElement?.closest<HTMLElement>(
          "[data-credential-provider]",
        )?.dataset.credentialProvider;
        const credentialRemoved =
          credentialProvider &&
          !hasStoredCredential(next.providers.find((item) => item.id === credentialProvider));
        if (
          document.hasFocus() &&
          (promptRemoved ||
            cancelRemoved ||
            noticeRemoved ||
            methodsRemoved ||
            credentialRemoved) &&
          !next.flow?.prompt
        ) {
          pendingFocus.current =
            next.flow?.status === "working"
              ? "cancel"
              : editorArea.current
                ? "editor"
                : "selection";
        }
        setState((previous) => {
          const outcome = previous?.flow;
          const acknowledgedOutcome =
            next.flow?.status !== "working" &&
            (next.flow?.id === acknowledged.current || next.flow?.id === presentedOutcome);
          const current = acknowledgedOutcome ? { ...next, flow: null } : next;
          return !delivered && !current.flow && outcome && outcome.status !== "working"
            ? { ...current, flow: outcome }
            : current;
        });
        setLoadingError("");
        loadFailed.current = false;
      }
      return { state: next, delivered, generation: request };
    } catch {
      if (alive.current && request === generation.current) {
        setLoadingError("Cannot load provider setup. Retrying.");
        if (!loadFailed.current)
          loadFailed.current = toastForeground("Cannot load provider setup. Retrying.", "error");
      }
    }
    return false;
  }

  useLayoutEffect(() => {
    if (!pendingFocus.current) return;
    const available = (button?: HTMLButtonElement | null) =>
      button?.isConnected && button.getAttribute("aria-disabled") !== "true" ? button : null;
    if (pendingFocus.current === "selection") selection.current?.focus();
    else if (pendingFocus.current === "editor") editorArea.current?.focus();
    else if (pendingFocus.current === "edit") {
      (
        available(editorOpener.current) ??
        available(editorButton.current) ??
        cancel.current ??
        selection.current
      )?.focus();
    } else if (pendingFocus.current === "overview") {
      const buttons =
        overviewHeading.current?.parentElement?.querySelectorAll<HTMLButtonElement>("button");
      const opener = [...(buttons ?? [])].find((button) =>
        overviewOpener.current === "add"
          ? button.hasAttribute("data-overview-add")
          : overviewOpener.current &&
            button.dataset.overviewProvider === overviewOpener.current.provider,
      );
      (available(opener) ?? overviewHeading.current)?.focus();
    } else cancel.current?.focus();
    pendingFocus.current = null;
  }, [state, editorProvider, adding, selected]);

  useEffect(() => {
    if (!deliveredError) return;
    const outcome = deliveredError;
    function present() {
      if (isForeground()) acknowledgePresented(outcome.id);
    }
    present();
    window.addEventListener("focus", present);
    document.addEventListener("visibilitychange", present);
    return () => {
      window.removeEventListener("focus", present);
      document.removeEventListener("visibilitychange", present);
    };
  }, [deliveredError]);

  useEffect(() => {
    alive.current = true;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      await refresh();
      if (!stopped) timer = setTimeout(() => void poll(), 1000);
    }
    async function open() {
      const acknowledged = await acknowledgement;
      if (stopped) return;
      if (!acknowledged && presentedOutcome) {
        if (!(await acknowledgeOutcome(presentedOutcome)) && alive.current) {
          reportActionError("Cannot acknowledge the provider outcome. Reopen setup to retry.");
        }
      }
      if (stopped) return;
      try {
        await sendProviderAction({ type: "refresh" });
      } catch {
        if (alive.current) {
          reportActionError("Cannot refresh Pi provider configuration. Try again.");
        }
      }
      if (!stopped) void poll();
    }
    void open();
    return () => {
      stopped = true;
      alive.current = false;
      clearTimeout(timer);
    };
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- One polling lifecycle per mounted dialog.
  }, []);

  async function act(action: ProviderSetupAction) {
    if (pending.current) return false;
    pending.current = true;
    setBusy(true);
    setActionError("");
    try {
      const result = await sendProviderAction(action);
      const latest = await refresh();
      if (action.type === "cancel" && action.waitForCompletion) {
        if (!latest) return false;
        if (
          !result ||
          typeof result !== "object" ||
          latest.generation !== generation.current ||
          (latest.state.flow?.status === "working" && latest.state.flow.id !== result.id)
        )
          throw new Error("Another provider operation is active.");
        if (
          !latest.delivered &&
          acknowledged.current !== result.id &&
          presentedOutcome !== result.id
        )
          setState((current) =>
            current && (!current.flow || current.flow.id === result.id)
              ? { ...current, flow: result }
              : current,
          );
      }
      return true;
    } catch (error) {
      if (alive.current) {
        const message =
          error instanceof HttpError && error.code === "provider-action-rejected"
            ? "The provider action is unavailable, expired, or another operation is active."
            : "The provider action could not be completed. Check its current status.";
        reportActionError(message);
      }
      await refresh();
      return false;
    } finally {
      pending.current = false;
      if (alive.current) setBusy(false);
    }
  }

  async function openUrl(url: string) {
    setActionError("");
    try {
      await openProviderUrl(url);
    } catch {
      if (alive.current) reportActionError("Cannot open the provider URL in the system browser.");
    }
  }

  const flow = state?.flow;
  const working = flow?.status === "working";
  const providerId = working ? flow.provider : selected || flow?.provider || "";
  const visibleFlow = flow && (working || flow.provider === providerId) ? flow : undefined;
  const provider = state?.providers.find((item) => item.id === providerId);
  const flowProvider = state?.providers.find((item) => item.id === visibleFlow?.provider);
  const unavailable = busy || refreshBusy || working || Boolean(loadingError);
  function returnToOverview() {
    pendingFocus.current = "overview";
    setSelected("");
    setAdding(false);
    setDeliveredError(undefined);
    setState((current) => (current ? { ...current, flow: null } : current));
  }
  const dismiss = useProviderDismissal({
    flow,
    editor,
    pending,
    act,
    close: closeDialog,
    returnToSelection: (focus) => {
      if (focus) pendingFocus.current = "selection";
      setEditorProvider(null);
    },
    inSelection: editorProvider === null && Boolean(adding || providerId || selectionMessage),
    returnToOverview,
    reportPending: () => reportActionError("Wait for the provider operation to finish."),
  });
  useImperativeHandle(controlRef, () => ({ dismiss }));

  useEffect(() => {
    if (!visibleFlow || visibleFlow.status === "working") return;
    const outcome = visibleFlow;
    function present() {
      if (!isForeground() || acknowledged.current === outcome.id) return;
      const kind = outcome.status === "failed" ? "error" : "completion";
      if (!nativeFeedback && resolveFeedbackSettings(feedback).events[kind].speech) {
        const operation = outcome.operation === "logout" ? "Credential removal" : "Sign in";
        const result =
          outcome.status === "complete"
            ? "complete"
            : outcome.status === "canceled"
              ? "canceled"
              : "failed";
        const reason = outcome.status === "failed" && outcome.message ? ` ${outcome.message}` : "";
        toastForeground(
          `${flowProvider?.name ?? outcome.provider}: ${operation} ${result}.${reason}`,
          outcome.status === "failed" ? "error" : "info",
        );
      }
      acknowledgePresented(outcome.id);
    }
    present();
    window.addEventListener("focus", present);
    document.addEventListener("visibilitychange", present);
    return () => {
      window.removeEventListener("focus", present);
      document.removeEventListener("visibilitychange", present);
    };
  }, [visibleFlow, flowProvider?.name, feedback, nativeFeedback]);

  return (
    <>
      {loadingError && <p>{loadingError}</p>}
      {actionError && <p>{actionError}</p>}
      {selectionMessage && <p>{selectionMessage}</p>}
      {state?.configurationError && <p>{state.configurationError}</p>}
      {!state && !loadingError && <p>Loading providers...</p>}
      {state && editorProvider === null && (
        <ProviderRefreshButton
          disabled={busy || refreshBusy}
          working={working}
          onPendingChange={setRefreshBusy}
          onSuccess={() => {
            setActionError("");
            void refresh();
          }}
          onFailure={() => setActionError("Cannot refresh Pi provider configuration. Try again.")}
        />
      )}
      {state && editorProvider === null && !adding && !providerId && !selectionMessage && (
        <ProviderOverview
          state={state}
          headingRef={overviewHeading}
          manage={(id) => {
            overviewOpener.current = { provider: id };
            pendingFocus.current = "selection";
            setSelected(id);
          }}
          add={() => {
            overviewOpener.current = "add";
            pendingFocus.current = "selection";
            setAdding(true);
          }}
        />
      )}
      {state && editorProvider === null && (adding || providerId || selectionMessage) && (
        <ProviderSelection
          providers={state.providers}
          providerId={providerId}
          provider={provider}
          working={working}
          unavailable={unavailable}
          selection={selection}
          methods={methods}
          editorButton={editorButton}
          returnFocus={editorOpener}
          editorStart={editorStart}
          back={returnToOverview}
          select={(next) => {
            setSelected(next);
            setDeliveredError(undefined);
            if (flow && !working && flow.provider !== next)
              setState((current) => (current ? { ...current, flow: null } : current));
          }}
          edit={(start) => {
            setEditorStart(start);
            setEditorProvider(providerId);
          }}
          act={(action) => void act(action)}
          llamaRefresh={
            <>
              <ProviderRefreshButton
                catalog="llama"
                disabled={unavailable}
                onPendingChange={setRefreshBusy}
                onSuccess={() => {
                  setActionError("");
                  void refresh();
                }}
                onFailure={() =>
                  setActionError(
                    "Cannot refresh llama.cpp models. Check its setup, server, and Pi offline settings.",
                  )
                }
              />
              <p>This contacts the configured server and does not load a model.</p>
            </>
          }
        />
      )}
      {state && editorProvider !== null && (
        <div ref={editorArea} tabIndex={-1}>
          <ProviderEditor
            controlRef={editor}
            provider={editorProvider}
            start={editorStart}
            storedCredential={hasStoredCredential(
              state.providers.find((item) => item.id === editorProvider),
            )}
            blocked={unavailable}
            changed={(id) => {
              setSelected(id);
              if (id !== editorProvider) {
                setEditorStart("overview");
                setEditorProvider(id);
              }
              void refresh();
            }}
            close={() => {
              pendingFocus.current = "edit";
              setEditorProvider(null);
            }}
          />
        </div>
      )}
      {visibleFlow && (
        <ProviderOperation
          flow={visibleFlow}
          name={flowProvider?.name}
          provider={provider}
          busy={busy || Boolean(loadingError)}
          promptArea={promptArea}
          noticeArea={noticeArea}
          cancel={cancel}
          act={act}
          openUrl={(url) => void openUrl(url)}
        />
      )}
      {deliveredError && (
        <section aria-label="Provider setup details">
          <p>
            {state?.providers.find((item) => item.id === deliveredError.provider)?.name ??
              deliveredError.provider}
            : {deliveredError.message}
          </p>
        </section>
      )}
    </>
  );
}

export function ProviderSetupDialog({
  controlRef,
  feedback,
  nested = false,
  toolbar = false,
}: {
  controlRef?: Ref<{ open: (provider?: string) => boolean }>;
  feedback?: FeedbackSettings;
  nested?: boolean;
  toolbar?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [initialProvider, setInitialProvider] = useState("");
  const [initialAdd, setInitialAdd] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef<HTMLElement>(null);
  const contents = useRef<{ dismiss: (reason: "escape" | "close" | "other") => void }>(null);
  useImperativeHandle(controlRef, () => ({
    open(provider) {
      if (!nested && modalOpen()) return false;
      returnFocus.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setInitialProvider(provider ?? "");
      setInitialAdd(false);
      setOpen(true);
      return true;
    },
  }));
  return (
    <Dialog
      open={open}
      onOpenChange={(next, details) => {
        if (next || !contents.current) setOpen(next);
        else contents.current.dismiss(details.reason === "escape-key" ? "escape" : "other");
      }}
    >
      <DialogTrigger
        render={
          <Button ref={trigger} type="button" render={toolbar ? <Toolbar.Button /> : undefined} />
        }
        onClick={() => {
          returnFocus.current = trigger.current;
          setInitialProvider("");
          setInitialAdd(nested);
        }}
      >
        {nested ? "Add provider" : "Provider management"}
      </DialogTrigger>
      <DialogContent
        initialFocus={title}
        finalFocus={() =>
          returnFocus.current?.isConnected ? returnFocus.current : trigger.current
        }
        showCloseButton={false}
        className="max-h-[calc(100vh-2rem)] overflow-y-auto"
      >
        <DialogHeader>
          <DialogTitle ref={title} tabIndex={-1}>
            Provider management
          </DialogTitle>
          <DialogDescription>Manage authentication, providers and models.</DialogDescription>
        </DialogHeader>
        {open && (
          <ProviderContents
            initialProvider={initialProvider}
            initialAdd={initialAdd}
            feedback={feedback}
            controlRef={contents}
            closeDialog={() => setOpen(false)}
          />
        )}
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={() => contents.current?.dismiss("close")}
          >
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
