import { useCallback, useEffect, useRef } from "react";
import { toastForeground } from "./foreground-toast";

type DeferredMessage = string | (() => string);
const messageText = (message: DeferredMessage) =>
  typeof message === "string" ? message : message();
type ToastType = "error" | "success" | "warning";
const showToast = (message: string, type: ToastType, record: boolean) =>
  record ? toastForeground(message, type) : toastForeground(message, type, false);

export function useDeferredToast(type: ToastType, record = true) {
  const pending = useRef<{ key: string; message: DeferredMessage }[]>([]);
  const flush = useCallback(() => {
    while (pending.current.length) {
      if (!showToast(messageText(pending.current[0]!.message), type, record)) return;
      pending.current.shift();
    }
  }, [record, type]);
  const report = useCallback(
    (
      message: string,
      deferredMessage: DeferredMessage = message,
      key = messageText(deferredMessage),
    ) => {
      if (pending.current.length) {
        const existing = pending.current.find((item) => item.key === key);
        if (existing) existing.message = deferredMessage;
        else pending.current.push({ key, message: deferredMessage });
        flush();
      } else if (!showToast(message, type, record)) {
        pending.current.push({ key, message: deferredMessage });
      }
    },
    [flush, record, type],
  );
  const clear = useCallback(() => {
    pending.current = [];
  }, []);
  const clearKey = useCallback((key: string) => {
    pending.current = pending.current.filter((item) => item.key !== key);
  }, []);
  useEffect(() => {
    window.addEventListener("focus", flush);
    document.addEventListener("visibilitychange", flush);
    return () => {
      window.removeEventListener("focus", flush);
      document.removeEventListener("visibilitychange", flush);
    };
  }, [flush]);
  return { report, clear, clearKey };
}
