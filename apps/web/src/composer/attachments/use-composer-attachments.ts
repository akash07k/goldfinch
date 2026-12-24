import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { announceForeground } from "../../feedback/foreground-announcement";
import { toastForeground } from "../../feedback/foreground-toast";
import { chooseAttachments } from "../../platform/platform";
import { isRemoteMode } from "../../platform/http";
import { useBrowserLeaveWarning } from "../../platform/use-browser-leave-warning";
import { readClipboardAttachments } from "./composer-clipboard";
import type { ComposerAttachment } from "./send-with-uploads";

type Item = { id: number; label: string; size: number | null; attachment: ComposerAttachment };
type NewItem = Omit<Item, "id">;

export function useComposerAttachments({
  cwd,
  active,
  onChange,
}: {
  cwd: string;
  active: RefObject<boolean>;
  onChange: () => void;
}) {
  const [items, setItems] = useState<Item[]>([]);
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [warning, setWarning] = useState("");
  const current = useRef<Item[]>([]);
  const nextId = useRef(0);
  const pending = useRef(new Set<Promise<void>>());
  const mounted = useRef(true);
  const fileInput = useRef<HTMLInputElement>(null);
  const finishPicker = useRef<(() => void) | undefined>(undefined);
  useBrowserLeaveWarning(isRemoteMode() && (items.length > 0 || picking || busy));

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      finishPicker.current?.();
      finishPicker.current = undefined;
    };
  }, []);

  const announce = useCallback(
    (message: string) => {
      if (active.current) announceForeground(message);
      else toastForeground(`${message} Session: ${cwd}`, "info");
    },
    [active, cwd],
  );
  const add = useCallback(
    (added: NewItem[], note = "") => {
      if (!mounted.current) return;
      const next = [...current.current];
      const messages: string[] = [];
      for (const item of added) next.push({ ...item, id: ++nextId.current });
      if (added.length === 1)
        messages.push(
          `Attached ${added[0]!.label}. ${next.length} attachment${next.length === 1 ? "" : "s"}.`,
        );
      else if (added.length > 1)
        messages.push(`Added ${added.length} attachments. ${next.length} attachments total.`);
      if (note) messages.push(added.length > 1 ? "Review attachment warnings." : note);
      if (messages.length) announce(messages.join(" "));
      if (!added.length) return;
      current.current = next;
      setItems(next);
      onChange();
    },
    [announce, onChange],
  );
  const remove = useCallback(
    (id: number) => {
      const item = current.current.find((entry) => entry.id === id);
      if (!item) return;
      const next = current.current.filter((entry) => entry.id !== id);
      current.current = next;
      setItems(next);
      onChange();
      announce(`Removed ${item.label}. ${next.length} attachment${next.length === 1 ? "" : "s"}.`);
    },
    [announce, onChange],
  );
  const clear = useCallback(
    (ids?: ReadonlySet<number>) => {
      const next = ids ? current.current.filter((entry) => !ids.has(entry.id)) : [];
      if (next.length === current.current.length) return;
      current.current = next;
      setItems(next);
      onChange();
    },
    [onChange],
  );
  const snapshot = useCallback(() => current.current, []);
  const isPending = useCallback(() => pending.current.size > 0, []);
  const waitForPending = useCallback(async () => {
    while (pending.current.size) await Promise.all(pending.current);
  }, []);
  const track = useCallback((operation: Promise<void>) => {
    pending.current.add(operation);
    setBusy(true);
    void operation.finally(() => {
      pending.current.delete(operation);
      if (mounted.current) setBusy(pending.current.size > 0);
    });
  }, []);
  const pick = useCallback(() => {
    if (pending.current.size) {
      announceForeground("Wait for attachments to finish.");
      return;
    }
    setPicking(true);
    setError("");
    setWarning("");
    if (isRemoteMode()) {
      const input = fileInput.current;
      if (!input) {
        setPicking(false);
        const message = "The file picker is unavailable.";
        setError(message);
        toastForeground(`Cannot attach files: ${message}`, "error");
        return;
      }
      const operation = new Promise<void>((resolve) => {
        finishPicker.current = resolve;
      });
      track(operation);
      input.value = "";
      try {
        input.click();
      } catch (failure) {
        finishPicker.current?.();
        finishPicker.current = undefined;
        setPicking(false);
        const message = failure instanceof Error ? failure.message : String(failure);
        setError(message);
        toastForeground(`Cannot attach files: ${message}`, "error");
      }
      return;
    }
    const operation = (async () => {
      try {
        const files = await chooseAttachments();
        if (files) {
          const warning = files
            .filter((file) => file.sizeError)
            .map((file) => `Size unavailable for ${file.path}: ${file.sizeError}.`)
            .join(" ");
          add(
            files.map(({ path, size }) => ({
              label: path.split(/[\\/]/u).at(-1) || path,
              size,
              attachment: { type: "file", path },
            })),
            warning,
          );
          if (warning && mounted.current) setWarning(warning);
        }
      } catch (failure) {
        const message = failure instanceof Error ? failure.message : String(failure);
        if (mounted.current) {
          setError(message);
          toastForeground(
            active.current
              ? `Cannot attach files: ${message}`
              : `Cannot attach files in ${cwd}: ${message}`,
            "error",
          );
        }
      } finally {
        if (mounted.current) setPicking(false);
      }
    })();
    track(operation);
  }, [active, add, cwd, track]);

  const finishRemotePick = useCallback(
    (files: File[]) => {
      if (!finishPicker.current) return;
      try {
        add(
          files.map((file) => ({
            label: file.name || "Selected file",
            size: file.size,
            attachment: { type: "upload", file },
          })),
        );
      } finally {
        finishPicker.current?.();
        finishPicker.current = undefined;
        if (mounted.current) setPicking(false);
      }
    },
    [add],
  );

  const paste = useCallback(
    (files: File[]) => {
      setError("");
      setWarning("");
      function reportFailure(message: string) {
        if (!mounted.current) return;
        setError(message);
        toastForeground(
          active.current ? `Cannot attach files: ${message}` : `Cannot paste in ${cwd}: ${message}`,
          "error",
        );
      }
      const operation = (async () => {
        try {
          if (isRemoteMode()) {
            if (!files.length)
              throw new Error("No accessible files were provided by the clipboard.");
            add(
              files.map((file) => ({
                label: file.name || "Pasted file",
                size: file.size,
                attachment: { type: "upload", file },
              })),
            );
            return;
          }
          const result = await readClipboardAttachments(files);
          const warning = result.warnings.join(" ");
          add(result.items, warning);
          if (result.errors.length) reportFailure(result.errors.join(" "));
          if (warning && mounted.current) setWarning(warning);
        } catch (failure) {
          const message = failure instanceof Error ? failure.message : String(failure);
          reportFailure(message);
        }
      })();
      track(operation);
    },
    [active, add, cwd, track],
  );

  return {
    items,
    picking,
    busy,
    error,
    warning,
    add,
    remove,
    clear,
    snapshot,
    isPending,
    waitForPending,
    fileInput,
    finishRemotePick,
    pick,
    paste,
  };
}
