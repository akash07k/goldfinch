import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App.tsx";
import { Toaster } from "./components/ui/toast";
import { ErrorScreen } from "./error-screen";
import { desktopQuitDraftReply, hasDesktop } from "./platform/platform";
import { installFrontendDiagnostics } from "./platform/frontend-diagnostics";
import { installQuitDraftBridge } from "./platform/quit-draft";
import { setRemoteMode } from "./platform/http";
import { browserConnectionTarget } from "./platform/connection/connection-settings";
import {
  countDraftsNeedingRecovery,
  frontendDraftsContext,
  initializeFrontendDrafts,
} from "./composer/draft/frontend-drafts";
import { CopyRecovery } from "./platform/copy-recovery";
import { DeferredInputProvider } from "./inputs/deferred-input";
import { initializeForegroundHistory } from "./feedback/foreground-history";
import { ForegroundSequenceRecovery } from "./feedback/foreground-sequence-recovery";
import { installGlobalRepeat } from "./feedback/global-repeat";
import "./index.css";

const desktop = hasDesktop();
let browserTarget: string | Error | undefined;
if (!desktop) {
  try {
    browserTarget = browserConnectionTarget(location.origin);
  } catch (error) {
    browserTarget = error instanceof Error ? error : new Error("Cannot read browser connections.");
  }
}
setRemoteMode(
  !desktop || new URLSearchParams(location.search).get("mode") === "remote",
  browserTarget,
);
const frontendDrafts = initializeFrontendDrafts();
if (desktop) {
  installGlobalRepeat();
  installQuitDraftBridge(desktopQuitDraftReply, async () =>
    countDraftsNeedingRecovery(await frontendDrafts),
  );
  installFrontendDiagnostics();
}

const root = createRoot(document.getElementById("root")!);
const sequence = desktop
  ? initializeForegroundHistory().then(
      () => false,
      () => true,
    )
  : Promise.resolve(false);
void Promise.all([frontendDrafts, sequence]).then(
  ([drafts, sequenceFailed]) =>
    root.render(
      <StrictMode>
        <ErrorScreen>
          <Toaster>
            <frontendDraftsContext.Provider value={drafts}>
              {drafts.warning && <p role="alert">{drafts.warning}</p>}
              {!drafts.restorable && (
                <p>Drafts may need manual recovery after this window closes or reloads.</p>
              )}
              {drafts.error && <p role="alert">{drafts.error}</p>}
              <CopyRecovery />
              <DeferredInputProvider>
                <App />
                {desktop && <ForegroundSequenceRecovery failed={sequenceFailed} />}
              </DeferredInputProvider>
            </frontendDraftsContext.Provider>
          </Toaster>
        </ErrorScreen>
      </StrictMode>,
    ),
  (failure: unknown) =>
    root.render(
      <p role="alert">
        Cannot start local draft storage:{" "}
        {failure instanceof Error ? failure.message : String(failure)}
      </p>,
    ),
);
