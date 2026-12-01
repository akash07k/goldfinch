import { useEffect, useRef } from "react";
import type { SessionDiscovery } from "contracts";
import type { Connection } from "../../platform/foundation";
import { toastForeground } from "../../feedback/foreground-toast";

export function SessionDiscoveryWarnings({
  discovery,
  streamError,
  connection,
}: {
  discovery: SessionDiscovery | undefined;
  streamError: string;
  connection: Connection;
}) {
  const previous = useRef(new Set<string>());
  const previousStreamError = useRef("");
  useEffect(() => {
    const problems =
      discovery?.type === "session-discovery-error"
        ? [JSON.stringify(["discovery", discovery.message])]
        : (discovery?.errors.map((error) =>
            JSON.stringify([error.kind, error.path, error.message]),
          ) ?? []);
    if (problems.some((problem) => !previous.current.has(problem)))
      toastForeground(
        discovery?.type === "session-discovery-error"
          ? discovery.message
          : "Session discovery reported problems. Check session information for details.",
        "error",
      );
    previous.current = new Set(problems);
  }, [discovery]);
  useEffect(() => {
    if (streamError && streamError !== previousStreamError.current)
      toastForeground(streamError, "error");
    previousStreamError.current = streamError;
  }, [streamError]);
  return (
    <>
      {connection === "reconnecting" && <p>Session discovery disconnected. Reconnecting.</p>}
      {streamError && <p>{streamError}</p>}
      {discovery?.type === "session-discovery-error" && <p>{discovery.message}</p>}
      {discovery?.type === "session-discovery" &&
        discovery.errors.some((error) => error.kind !== "external-change") && (
          <div>
            <p>Some session information is unavailable:</p>
            <ul>
              {discovery.errors
                .filter((error) => error.kind !== "external-change")
                .map((error, index) => (
                  <li key={`${error.kind}:${error.path}:${index}`}>
                    {error.path}: {error.message}
                  </li>
                ))}
            </ul>
          </div>
        )}
    </>
  );
}
