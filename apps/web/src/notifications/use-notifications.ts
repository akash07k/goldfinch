import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { Notification, PendingNotification } from "contracts";
import { useDeferredErrorToast } from "../feedback/use-deferred-error-toast";
import { useDeferredToast } from "../feedback/use-deferred-toast";
import type { Connection } from "../platform/foundation";
import { captureRequestOwner, HttpError } from "../platform/http";
import {
  clearAllNotifications,
  loadNotifications,
  loadPendingNotifications,
  loadNotificationStatus,
  notificationDelivery,
  notificationTarget,
  removeNotification,
  subscribeNotificationEvents,
} from "./notification-client";

export function useNotifications(connection: Connection) {
  const [history, setHistory] = useState<Notification[]>([]);
  const [historyFresh, setHistoryFresh] = useState(false);
  const [pending, setPending] = useState<PendingNotification[]>([]);
  const [pendingFresh, setPendingFresh] = useState(false);
  const [previousConnection, setPreviousConnection] = useState(connection);
  const [loadErrors, setLoadErrors] = useState({ history: "", pending: "", status: "" });
  const [clearErrors, setClearErrors] = useState<{ target: string; message: string }[]>([]);
  const [backendError, setBackendError] = useState("");
  // Announced once per failure; later status reloads only update the text.
  const [backendAlert, setBackendAlert] = useState<{ message: string }>();
  const failureKnown = useRef(false);
  const [revision, setRevision] = useState(0);
  const [clearing, setClearing] = useState(false);
  const active = useRef(false);
  const clearingRef = useRef(false);
  const clearingEntry = useRef<{ entry: Notification; ownsRequest: () => boolean } | undefined>(
    undefined,
  );
  const currentConnection = useRef(connection);
  const clearSuccessId = useRef(0);
  const { report: reportClearError, clearKey: clearDeferredError } = useDeferredErrorToast(false);
  const { report: reportClearSuccess } = useDeferredToast("success");
  if (previousConnection !== connection) {
    setPreviousConnection(connection);
    setHistoryFresh(false);
    setPendingFresh(false);
  }
  const delivery = useSyncExternalStore(
    notificationDelivery.subscribe,
    notificationDelivery.snapshot,
  );
  const changed = useCallback((event: "change" | "pending-change" | "error") => {
    if (event === "change") setHistoryFresh(false);
    if (event === "pending-change") setPendingFresh(false);
    if (event === "error") {
      const message = "The backend could not save a notification. It may be missing from history.";
      failureKnown.current = true;
      setBackendError(message);
      setBackendAlert({ message });
    }
    setRevision((value) => value + 1);
  }, []);
  useEffect(() => subscribeNotificationEvents(changed), [changed]);

  useLayoutEffect(() => {
    currentConnection.current = connection;
  }, [connection]);

  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);

  useEffect(() => {
    notificationDelivery.setConnected(connection === "connected");
    return () => notificationDelivery.setConnected(false);
  }, [connection]);
  useEffect(() => {
    function beforeUnload(event: BeforeUnloadEvent) {
      const current = notificationDelivery.snapshot();
      if (!current.queued && !current.sending) return;
      event.preventDefault();
      event.returnValue = "";
    }
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }, []);

  useEffect(() => {
    if (connection !== "connected") return;
    let active = true;
    const ownsRequest = captureRequestOwner();
    const valid = () => active && ownsRequest();
    function setLoadError(key: keyof typeof loadErrors, message: string) {
      setLoadErrors((current) => ({ ...current, [key]: message }));
    }
    void loadNotifications().then(
      (nextHistory) => {
        if (!valid()) return;
        setHistory((previous) => {
          const held = clearingEntry.current;
          if (
            !held ||
            !held.ownsRequest() ||
            nextHistory.entries.some((item) => item.id === held.entry.id)
          )
            return nextHistory.entries;
          const index = previous.findIndex((item) => item.id === held.entry.id);
          const entries = [...nextHistory.entries];
          entries.splice(index < 0 ? 0 : Math.min(index, entries.length), 0, held.entry);
          return entries;
        });
        setHistoryFresh(true);
        setLoadError("history", "");
      },
      () => {
        if (!valid()) return;
        setHistoryFresh(false);
        setLoadError("history", "Cannot load notification history.");
      },
    );
    void loadPendingNotifications().then(
      (nextPending) => {
        if (!valid()) return;
        setPending(nextPending);
        setPendingFresh(true);
        setLoadError("pending", "");
      },
      () => {
        if (!valid()) return;
        setPending([]);
        setPendingFresh(false);
        setLoadError("pending", "Cannot load pending inputs.");
      },
    );
    void loadNotificationStatus().then(
      (status) => {
        if (!valid()) return;
        const message =
          status === 0
            ? ""
            : status === 1
              ? "1 backend notification save failed since startup. It may be missing from history."
              : `${status} backend notification saves failed since startup. They may be missing from history.`;
        setBackendError(message);
        if (message && !failureKnown.current) setBackendAlert({ message });
        failureKnown.current = Boolean(message);
        setLoadError("status", "");
      },
      () => {
        if (!valid()) return;
        setLoadError("status", "Cannot load notification storage status.");
      },
    );
    return () => {
      active = false;
    };
  }, [connection, revision]);

  async function clear(id?: string) {
    if (clearingRef.current || connection !== "connected" || !historyFresh) return false;
    const ownsRequest = captureRequestOwner();
    let target: string | undefined;
    const valid = () =>
      active.current && currentConnection.current === "connected" && ownsRequest();
    clearingRef.current = true;
    const entry = history.find((item) => item.id === id);
    if (entry) clearingEntry.current = { entry, ownsRequest };
    setClearing(true);
    try {
      target = notificationTarget();
      if (id) await removeNotification(id);
      else await clearAllNotifications();
      if (!active.current) return false;
      const successMessage = () =>
        `${id ? "Notification" : "Notification history"} cleared${ownsRequest() ? "" : " on the original backend"}.`;
      reportClearSuccess(successMessage(), successMessage, String(clearSuccessId.current++));
      if (!valid()) return false;
      setClearErrors((current) =>
        current.filter((error) => error.target && error.target !== target),
      );
      clearDeferredError(target);
      clearDeferredError("");
      setHistoryFresh(false);
      setRevision((value) => value + 1);
      return true;
    } catch (failure) {
      if (!active.current) return false;
      const detail = failure instanceof Error ? failure.message : "Cannot clear notification.";
      const message = !target
        ? `Cannot clear notification: ${detail}`
        : !valid()
          ? "Notification clear result is uncertain. Check the original backend's history before retrying."
          : failure instanceof HttpError && failure.status < 500
            ? `Cannot clear notification: ${detail}`
            : `Notification clear result is uncertain. Refresh history before retrying. ${detail}`;
      const errorTarget = target ?? "";
      setClearErrors((current) => [
        ...current.filter((error) => error.target !== errorTarget),
        { target: errorTarget, message },
      ]);
      reportClearError(message, message, errorTarget);
      if (valid() && (entry || !(failure instanceof HttpError) || failure.status >= 500)) {
        setHistoryFresh(false);
        setRevision((value) => value + 1);
      }
      return false;
    } finally {
      clearingRef.current = false;
      clearingEntry.current = undefined;
      if (active.current) setClearing(false);
    }
  }
  return {
    history,
    historyFresh: connection === "connected" && historyFresh,
    pending,
    pendingFresh: connection === "connected" && pendingFresh,
    error: [...Object.values(loadErrors), ...clearErrors.map((error) => error.message)]
      .filter(Boolean)
      .join(" "),
    backendError,
    backendAlert,
    delivery,
    clearing,
    clear,
  };
}
