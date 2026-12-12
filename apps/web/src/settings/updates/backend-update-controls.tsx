import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { NativeSelect } from "@/components/ui/native-select";
import { captureRequestOwner, HttpError, postJson, requestJson } from "../../platform/http";
import { hasDesktop, openProviderUrl } from "../../platform/platform";
import { ReleaseNotes } from "./release-notes";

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

export function BackendUpdateControls() {
  const [target, setTarget] = useState<BackendTarget>();
  const [message, setMessage] = useState("");
  const [update, setUpdate] = useState<Update>();
  const [busy, setBusy] = useState(false);
  const alive = useRef(false);
  const ownsRequest = useRef<() => boolean>(() => false);
  const running = useRef(false);

  function current() {
    if (!alive.current) return false;
    if (ownsRequest.current()) return true;
    setTarget(undefined);
    setUpdate(undefined);
    setMessage("The backend connection changed. Close and reopen these update options.");
    return false;
  }

  async function loadTarget() {
    return parseTarget(await requestJson("/api/backend-updates", "Cannot read backend updates"));
  }

  useEffect(() => {
    let active = true;
    alive.current = true;
    ownsRequest.current = captureRequestOwner();
    void loadTarget().then(
      (value) => {
        if (active && current()) setTarget(value);
      },
      (error: unknown) => {
        if (active && current()) setMessage(`Cannot read backend update options: ${detail(error)}`);
      },
    );
    return () => {
      active = false;
      alive.current = false;
    };
  }, []);

  async function run(action: "channel" | "check", includePrerelease: boolean) {
    if (running.current || !current()) return;
    running.current = true;
    setBusy(true);
    setMessage("");
    setUpdate(undefined);
    try {
      const response = await requestJson(
        `/api/backend-updates/${action}`,
        "Cannot update backend options",
        postJson({ includePrerelease }),
      );
      if (!current()) return;
      if (action === "channel") {
        setTarget(parseTarget(response));
        setMessage("The backend update channel was changed for all connected clients.");
      } else {
        const result = parseUpdate(response);
        setUpdate(result);
        setMessage(
          result.status === "none"
            ? "No newer matching backend package was found in the most recent 100 GitHub releases."
            : `Backend version ${result.version} is available.`,
        );
      }
    } catch (error) {
      if (!current()) return;
      if (error instanceof HttpError && error.code === "channel-changed") {
        try {
          const value = await loadTarget();
          if (!current()) return;
          setTarget(value);
          setMessage("Another client changed the backend update channel. Check again.");
        } catch (refreshError) {
          if (current())
            setMessage(`Cannot refresh the backend update channel: ${detail(refreshError)}`);
        }
      } else {
        setMessage(
          `Cannot ${action === "check" ? "check for updates" : "change the channel"}: ${detail(error)}`,
        );
      }
    } finally {
      running.current = false;
      if (alive.current) setBusy(false);
    }
  }

  return (
    <>
      {target?.target === "desktop" ? (
        <p>This backend is part of a desktop application and updates with that desktop.</p>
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
                  disabled={busy}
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
                disabled={busy}
                focusableWhenDisabled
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
                          if (current()) setMessage(`Cannot open the release: ${detail(error)}`);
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
    </>
  );
}
