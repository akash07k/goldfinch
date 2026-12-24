import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { NativeSelect } from "@/components/ui/native-select";
import { toastForeground } from "../../feedback/foreground-toast";
import { captureRequestOwner, HttpError, postJson, requestJson } from "../../platform/http";
import { hasDesktop, openProviderUrl } from "../../platform/platform";
import { ReleaseNotes } from "./release-notes";
import { useRetryFocus } from "../use-retry-focus";

type BackendTarget = { target: "desktop" } | { target: "standalone"; includePrerelease: boolean };
type Update = { status: "none" } | { status: "available"; version: string; notes: string };

function parseTarget(value: unknown): BackendTarget {
  if (typeof value === "object" && value !== null && "target" in value) {
    if (value.target === "desktop") return { target: "desktop" };
    if (
      value.target === "standalone" &&
      "includePrerelease" in value &&
      typeof value.includePrerelease === "boolean"
    )
      return { target: "standalone", includePrerelease: value.includePrerelease };
  }
  throw new Error("The backend returned invalid update options.");
}

function parseUpdate(value: unknown): Update {
  if (typeof value === "object" && value !== null && "status" in value) {
    if (value.status === "none") return { status: "none" };
    if (
      value.status === "available" &&
      "version" in value &&
      typeof value.version === "string" &&
      value.version.length > 0 &&
      "notes" in value &&
      typeof value.notes === "string"
    )
      return { status: "available", version: value.version, notes: value.notes };
  }
  throw new Error("The backend returned an invalid update result.");
}

function detail(error: unknown) {
  return error instanceof Error
    ? error.message
    : typeof error === "string"
      ? error
      : "Unknown error.";
}

export function BackendUpdateControls({
  available = true,
  autoCheck = false,
  onAvailable,
  children,
}: {
  available?: boolean;
  autoCheck?: boolean;
  onAvailable?: (available: boolean) => void;
  children?: (content: ReactNode) => ReactNode;
}) {
  const [target, setTarget] = useState<BackendTarget>();
  const [message, setMessage] = useState("");
  const [update, setUpdate] = useState<Update>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const generation = useRef(0);
  const ownsRequest = useRef<() => boolean>(() => false);
  const running = useRef(false);
  const keepFocus = useRetryFocus(
    () =>
      document.getElementById("backend-update-channel") ??
      document.getElementById("backend-update-desktop"),
  );
  // While loading, the shown channel may belong to the previous backend.
  const blocked = busy || failed || loading || !available;

  function current(version: number) {
    if (version !== generation.current) return false;
    if (ownsRequest.current()) return true;
    setFailed(true);
    setUpdate(undefined);
    onAvailable?.(false);
    setMessage("The backend connection changed. Retry to load these update options.");
    return false;
  }

  async function loadTarget() {
    return parseTarget(await requestJson("/api/backend-updates", "Cannot read backend updates"));
  }

  const receiveTarget = useEffectEvent((version: number, value: BackendTarget) => {
    if (!current(version)) return;
    setTarget(value);
    setFailed(false);
    setLoading(false);
    setMessage("");
    if (autoCheck && value.target === "standalone")
      void run("check", value.includePrerelease, true);
  });
  const reportTargetError = useEffectEvent((version: number, error: unknown) => {
    if (!current(version)) return;
    const message = `Cannot read backend update options: ${detail(error)}`;
    setFailed(true);
    setLoading(false);
    setMessage(message);
    if (autoCheck) toastForeground(message, "error", false);
  });
  const clearAvailable = useEffectEvent(() => onAvailable?.(false));

  useEffect(() => {
    clearAvailable();
    // oxlint-disable-next-line react/set-state-in-effect -- Each load attempt starts a fresh status.
    setMessage(available && attempt ? "Loading backend update options..." : "");
    setLoading(true);
    if (!available) return;
    const version = ++generation.current;
    ownsRequest.current = captureRequestOwner();
    void loadTarget().then(
      (value) => receiveTarget(version, value),
      (error: unknown) => reportTargetError(version, error),
    );
    return () => {
      // oxlint-disable-next-line react-hooks/exhaustive-deps -- A request counter, not a DOM ref.
      generation.current++;
      running.current = false;
      setBusy(false);
      setUpdate(undefined);
      clearAvailable();
    };
  }, [available, attempt]);

  async function run(action: "channel" | "check", includePrerelease: boolean, automatic = false) {
    const version = generation.current;
    // The automatic check follows a successful load, before that state has rendered.
    if (running.current || (!automatic && (failed || loading)) || !available || !current(version))
      return;
    running.current = true;
    setBusy(true);
    setMessage(action === "check" ? "Checking for backend updates..." : "");
    setUpdate(undefined);
    onAvailable?.(false);
    try {
      const response = await requestJson(
        `/api/backend-updates/${action}`,
        "Cannot update backend options",
        postJson({ includePrerelease }),
      );
      if (!current(version)) return;
      if (action === "channel") {
        setTarget(parseTarget(response));
        setMessage("The backend update channel was changed for all connected clients.");
      } else {
        const result = parseUpdate(response);
        setUpdate(result);
        onAvailable?.(result.status === "available");
        setMessage(
          result.status === "none"
            ? "No newer matching backend package was found in the most recent 100 GitHub releases."
            : `Backend version ${result.version} is available.`,
        );
        if (automatic && result.status === "available")
          toastForeground(
            `Backend version ${result.version} is available. Open Updates to review it.`,
            "info",
            false,
          );
      }
    } catch (error) {
      if (!current(version)) return;
      if (error instanceof HttpError && error.code === "channel-changed") {
        try {
          const value = await loadTarget();
          if (!current(version)) return;
          setTarget(value);
          const message = "Another client changed the backend update channel. Check again.";
          setMessage(message);
          if (automatic) toastForeground(message, "warning", false);
        } catch (refreshError) {
          if (current(version)) {
            const message = `Cannot refresh the backend update channel: ${detail(refreshError)}`;
            setMessage(message);
            if (automatic) toastForeground(message, "error", false);
          }
        }
      } else {
        const message = `Cannot ${action === "check" ? "check for updates" : "change the channel"}: ${detail(error)}`;
        setMessage(message);
        if (automatic) toastForeground(message, "error", false);
      }
    } finally {
      if (version === generation.current) {
        running.current = false;
        setBusy(false);
      }
    }
  }

  const content = (
    <>
      {!available && <p>Reconnect to check for backend updates.</p>}
      {target?.target === "desktop" ? (
        <p id="backend-update-desktop" tabIndex={-1}>
          This backend is part of a desktop application and updates with that desktop.
        </p>
      ) : (
        <>
          {target?.target === "standalone" ? (
            <>
              <p>This standalone backend must be updated manually on its host.</p>
              <Field>
                <FieldLabel htmlFor="backend-update-channel">Backend release channel</FieldLabel>
                <NativeSelect
                  id="backend-update-channel"
                  aria-describedby="backend-update-channel-description"
                  value={target.includePrerelease ? "prerelease" : "stable"}
                  // aria-disabled keeps focus here; run() ignores changes while blocked.
                  aria-disabled={blocked || undefined}
                  onChange={(event) => {
                    void run("channel", event.currentTarget.value === "prerelease");
                  }}
                >
                  <option value="stable">Stable only</option>
                  <option value="prerelease">Include prereleases</option>
                </NativeSelect>
                <FieldDescription id="backend-update-channel-description">
                  This choice is shared by connected clients and resets when the backend restarts.
                  Prerelease installations include prereleases by default; stable installations do
                  not.
                </FieldDescription>
              </Field>
              <Button
                type="button"
                disabled={blocked}
                onClick={() => void run("check", target.includePrerelease)}
              >
                Check for backend updates
              </Button>
              <p>Checks consider only the most recent 100 GitHub releases.</p>
              {update?.status === "available" && (
                <>
                  <ReleaseNotes notes={update.notes} />
                  <p>
                    <a
                      href={`https://github.com/akash07k/goldfinch/releases/tag/v${encodeURIComponent(update.version)}`}
                      className="underline underline-offset-4"
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={(event) => {
                        if (!hasDesktop()) return;
                        event.preventDefault();
                        void openProviderUrl(event.currentTarget.href).catch((error: unknown) => {
                          setMessage(`Cannot open the release: ${detail(error)}`);
                        });
                      }}
                    >
                      Open the backend release on GitHub
                    </a>
                  </p>
                </>
              )}
            </>
          ) : (
            <p>
              If this backend belongs to a desktop application, update it on that desktop. A
              standalone backend must be updated manually on its host.
            </p>
          )}
          <p>
            Before stopping it, warn all connected users and ask them to save or copy unsent work.
            The backend cannot count or save work held by other clients.
          </p>
          <p>
            Back up the package and user data, stop the backend, and replace its generated files
            together with the matching release package. Preserve configuration and user data, then
            restart it. If replacement or restart fails, restore the generated files from the same
            backup. See “Updating a standalone backend” in the user guide.
          </p>
        </>
      )}
      <p role="status">{message}</p>
      {failed && (
        <Button
          type="button"
          variant="outline"
          disabled={!available}
          onClick={(event) => {
            keepFocus(event.currentTarget);
            setAttempt((value) => value + 1);
          }}
        >
          Retry loading update options
        </Button>
      )}
    </>
  );
  return children ? children(content) : content;
}
