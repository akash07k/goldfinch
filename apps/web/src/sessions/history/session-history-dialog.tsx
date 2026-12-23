import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { TreeView } from "@primer/react";
import type { ReadingSettings, SessionHistory } from "contracts";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { announceForeground } from "../../feedback/foreground-announcement";
import { HistoryItem } from "./history-item";
import {
  adjacentSplit,
  copyHistoryText,
  filterForKey,
  historyFilters,
  type HistoryFilter,
} from "./history-keys";
import { historyTree } from "./history-tree";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

type Entry = SessionHistory["entries"][number];

export function SessionHistoryDialog({
  open,
  history,
  loading,
  busy,
  reading,
  error,
  confirming = false,
  confirmingAttachments = [],
  summarizing = false,
  cancelling = false,
  onClose,
  onSelect,
  onConfirm,
  onCancelSummary,
  onSetLabel,
  retry,
  finalFocus,
}: {
  open: boolean;
  history?: SessionHistory;
  loading: boolean;
  busy: boolean;
  reading?: ReadingSettings;
  error: string;
  confirming?: boolean;
  confirmingAttachments?: string[];
  summarizing?: boolean;
  cancelling?: boolean;
  onClose: () => void;
  onSelect: (entry: Entry, summary?: { summarize: boolean; customInstructions: string }) => void;
  onConfirm?: (accepted: boolean) => void;
  onCancelSummary?: () => void;
  onSetLabel?: (entry: Entry, label: string) => Promise<boolean>;
  retry?: () => void;
  finalFocus?: () => HTMLElement | true | null;
}) {
  const close = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const cancelSummary = useRef<HTMLButtonElement>(null);
  const labelInput = useRef<HTMLInputElement>(null);
  const tree = useRef<HTMLDivElement>(null);
  const wasOpen = useRef(false);
  const wasConfirming = useRef(false);
  const returningToHistory = useRef(false);
  const confirmationFocus = useRef<HTMLElement | null>(null);
  const selectedEntry = useRef<string>(undefined);
  const returningEntry = useRef<string>(undefined);
  const wasSummarizing = useRef(false);
  const hadSearch = useRef(false);
  const resultCount = useRef(0);
  const pendingSearchFeedback = useRef(false);
  const feedbackPrefix = useRef("");
  const refocusTree = useRef(false);
  const [summarize, setSummarize] = useState(false);
  const [instructions, setInstructions] = useState("");
  const [filter, setFilter] = useState<HistoryFilter>("default");
  const [filterInitialized, setFilterInitialized] = useState(false);
  const [search, setSearch] = useState("");
  const [toggled, setToggled] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [editingLabel, setEditingLabel] = useState<Entry>();
  const [labelText, setLabelText] = useState("");
  if (open && history && !filterInitialized) {
    setFilterInitialized(true);
    setFilter(history.treeFilterMode ?? "default");
  }
  useEffect(() => {
    if (!open) {
      // oxlint-disable-next-line react/set-state-in-effect -- Reset the dialog draft when it closes.
      setSummarize(false);
      setInstructions("");
      setFilter("default");
      setFilterInitialized(false);
      setSearch("");
      setToggled(new Map());
      hadSearch.current = false;
      pendingSearchFeedback.current = false;
      feedbackPrefix.current = "";
      refocusTree.current = false;
      setEditingLabel(undefined);
      setLabelText("");
    }
  }, [open]);
  const question = confirmingAttachments.length
    ? "Replace your unsent draft with historical text?"
    : "Replace your unsent text with historical text?";
  const confirmationDescription = confirmingAttachments.length
    ? "These unsent attachments will be discarded:"
    : "Original entries remain in history. Attachments must be added again.";
  function historyFocus(returning = false) {
    const entryId = returningEntry.current ?? selectedEntry.current;
    const selected =
      returning && entryId
        ? document.getElementById(`history-${encodeURIComponent(entryId)}`)
        : null;
    return (
      (selected && tree.current?.contains(selected) ? selected : null) ??
      tree.current?.querySelector<HTMLElement>('[role="treeitem"][aria-current="true"]') ??
      tree.current?.querySelector<HTMLElement>('[role="treeitem"]') ??
      close.current
    );
  }
  function focusHistory(returning: boolean) {
    const target = historyFocus(returning);
    const preferred = historyFocus();
    // Primer redirects focus entering the tree to its current item.
    if (target !== preferred && preferred && tree.current?.contains(preferred)) preferred.focus();
    target?.focus();
  }
  useLayoutEffect(() => {
    const enteringConfirmation = open && confirming && !wasConfirming.current;
    const announceConfirmation = open && confirming && wasOpen.current && !wasConfirming.current;
    const startSummary = open && summarizing && !wasSummarizing.current;
    wasOpen.current = open;
    wasConfirming.current = confirming;
    wasSummarizing.current = summarizing;
    if (!open) {
      returningToHistory.current = false;
      confirmationFocus.current = null;
      selectedEntry.current = undefined;
      returningEntry.current = undefined;
    } else if (confirming) {
      returningToHistory.current = true;
      if (enteringConfirmation) returningEntry.current = selectedEntry.current;
      cancel.current?.focus();
      confirmationFocus.current = cancel.current;
      if (announceConfirmation) {
        const names = confirmingAttachments.length ? ` ${confirmingAttachments.join(", ")}.` : "";
        announceForeground(`${question} ${confirmationDescription}${names}`);
      }
    } else if (editingLabel) {
      returningToHistory.current = true;
      labelInput.current?.focus();
    } else if (startSummary) {
      cancelSummary.current?.focus();
    } else if (!busy) {
      const focused = document.activeElement;
      const dialog = tree.current?.closest('[role="dialog"]');
      if (returningToHistory.current) {
        const frame = requestAnimationFrame(() => {
          returningToHistory.current = false;
          const current = document.activeElement;
          if (
            current === document.body ||
            current === dialog ||
            current === confirmationFocus.current
          ) {
            focusHistory(true);
          }
          confirmationFocus.current = null;
          returningEntry.current = undefined;
        });
        return () => cancelAnimationFrame(frame);
      } else if (loading) close.current?.focus();
      else if (focused === close.current || focused === document.body) historyFocus()?.focus();
    }
  }, [
    busy,
    confirming,
    confirmingAttachments,
    confirmationDescription,
    loading,
    open,
    question,
    summarizing,
    editingLabel,
  ]);
  const { roots, matches, currentId } = useMemo(() => {
    const tokens = search.toLowerCase().split(/\s+/).filter(Boolean);
    return historyTree(
      history ?? { entries: [], leafId: null },
      (entry) =>
        entry.filters.includes(filter) &&
        tokens.every((token) => entry.searchText.toLowerCase().includes(token)),
    );
  }, [filter, history, search]);
  // Searching or narrowing the filter opens branches, so matches are not hidden in closed ones.
  const searching = search.trim() !== "" || filter !== (history?.treeFilterMode ?? "default");
  const emptyMessage =
    open && history && !loading && !confirming && !editingLabel && roots.length === 0
      ? history.entries.length === 0
        ? "No history entries."
        : "No matching history entries."
      : "";
  useEffect(() => {
    resultCount.current = matches.size;
  }, [matches.size]);
  useEffect(() => {
    if (emptyMessage && !pendingSearchFeedback.current) announceForeground(emptyMessage);
  }, [emptyMessage]);
  useEffect(() => {
    if (
      !open ||
      !history ||
      loading ||
      confirming ||
      editingLabel ||
      !pendingSearchFeedback.current
    )
      return;
    const active = Boolean(search.trim());
    const timer = window.setTimeout(() => {
      const count = resultCount.current;
      const entries = `${count} history ${count === 1 ? "entry" : "entries"}`;
      const message =
        !active && hadSearch.current
          ? `Search cleared. ${entries}.`
          : count
            ? `${entries} found.`
            : history.entries.length
              ? "No matching history entries."
              : "No history entries.";
      if (!active) hadSearch.current = false;
      pendingSearchFeedback.current = false;
      announceForeground(feedbackPrefix.current + message);
      feedbackPrefix.current = "";
    }, 500);
    return () => window.clearTimeout(timer);
  }, [open, history, loading, confirming, editingLabel, search, filter]);
  useLayoutEffect(() => {
    if (!refocusTree.current) return;
    refocusTree.current = false;
    if (tree.current) focusHistory(true);
    else document.getElementById("history-filter")?.focus();
  }, [filter]);

  function changeFilter(next: HistoryFilter, announcement = "") {
    pendingSearchFeedback.current = true;
    feedbackPrefix.current = announcement;
    setFilter(next);
    setToggled(new Map());
  }

  function treeKeys(event: KeyboardEvent<HTMLDivElement>) {
    const item = event.target;
    if (
      !history ||
      !(item instanceof HTMLElement) ||
      item.getAttribute("role") !== "treeitem" ||
      !event.currentTarget.contains(item) ||
      !event.ctrlKey ||
      event.altKey ||
      event.metaKey ||
      event.shiftKey
    )
      return;
    const key = event.key.toLowerCase();
    if (key === "arrowleft" || key === "arrowright") {
      const earlier = key === "arrowleft";
      const split = adjacentSplit(event.currentTarget, item, earlier ? -1 : 1);
      if (split) split.focus();
      else announceForeground(`No ${earlier ? "earlier" : "later"} entry with other branches.`);
    } else if (key === "c") {
      // Text selected in the dialog keeps the browser's own copy.
      const selection = window.getSelection();
      const dialog = event.currentTarget.closest('[role="dialog"]');
      if (selection?.toString() && dialog?.contains(selection.anchorNode)) return;
      const entry = history.entries.find(
        (candidate) => `history-${encodeURIComponent(candidate.id)}` === item.id,
      );
      if (entry && !event.repeat) void copyHistoryText(history.sessionId, entry.id);
    } else {
      const next = filterForKey(key, filter);
      if (!next) return;
      if (!busy && !event.repeat) {
        const announcement = `${historyFilters.find((option) => option.value === next)!.label} filter.`;
        if (next === filter) announceForeground(announcement);
        else {
          refocusTree.current = true;
          changeFilter(next, `${announcement} `);
        }
      }
    }
    event.preventDefault();
    event.stopPropagation();
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) return;
        if (confirming) onConfirm?.(false);
        else if (editingLabel && !busy) setEditingLabel(undefined);
        else if (!busy) onClose();
      }}
    >
      <DialogContent
        initialFocus={() => (confirming ? cancel.current : historyFocus())}
        finalFocus={finalFocus}
        showCloseButton={false}
      >
        <DialogHeader>
          <DialogTitle>
            {confirming ? question : editingLabel ? "Edit history label" : "Session history"}
          </DialogTitle>
          <DialogDescription>
            {confirming
              ? confirmationDescription
              : editingLabel
                ? `Label for ${editingLabel.label}. Clear the text to remove it.`
                : "Choose a point to continue from. Nothing is deleted."}
          </DialogDescription>
        </DialogHeader>
        {confirming ? (
          confirmingAttachments.length > 0 && (
            <ul>
              {confirmingAttachments.map((name, index) => (
                <li key={index}>{name}</li>
              ))}
            </ul>
          )
        ) : (
          <>
            {loading && <p>Loading history...</p>}
            {busy && <p>{editingLabel ? "Saving history label..." : "Navigating history..."}</p>}
            {error && <p>{error}</p>}
          </>
        )}
        {editingLabel && !confirming && (
          <Field>
            <FieldLabel htmlFor="history-label">Label</FieldLabel>
            <Input
              ref={labelInput}
              id="history-label"
              value={labelText}
              disabled={busy}
              onChange={(event) => setLabelText(event.target.value)}
            />
          </Field>
        )}
        {history && !loading && !confirming && !editingLabel && (
          <>
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="history-search">Search history</FieldLabel>
                <Input
                  id="history-search"
                  type="search"
                  value={search}
                  disabled={busy}
                  aria-describedby="history-search-description"
                  onChange={(event) => {
                    if (event.target.value.trim()) hadSearch.current = true;
                    pendingSearchFeedback.current = true;
                    feedbackPrefix.current = "";
                    setSearch(event.target.value);
                    setToggled(new Map());
                  }}
                />
                <FieldDescription id="history-search-description">
                  Search includes the first 200 characters of message content.
                </FieldDescription>
              </Field>
              <Field>
                <FieldLabel htmlFor="history-filter">History filter</FieldLabel>
                <NativeSelect
                  id="history-filter"
                  value={filter}
                  disabled={busy}
                  onChange={(event) => {
                    const selected = historyFilters.find(
                      (item) => item.value === event.target.value,
                    );
                    if (!selected) throw new Error("Invalid history filter.");
                    changeFilter(selected.value);
                  }}
                >
                  {historyFilters.map((item) => (
                    <option key={item.value} value={item.value}>
                      {item.label}
                    </option>
                  ))}
                </NativeSelect>
              </Field>
              <Field orientation="horizontal">
                <input
                  id="history-summarize"
                  type="checkbox"
                  aria-describedby="history-summary-description"
                  checked={summarize}
                  disabled={busy}
                  onChange={(event) => setSummarize(event.target.checked)}
                />
                <FieldLabel htmlFor="history-summarize">Summarize abandoned branch</FieldLabel>
              </Field>
              <FieldDescription id="history-summary-description">
                Summarizing may send conversation content to the selected model provider.
              </FieldDescription>
              {summarize && (
                <Field>
                  <FieldLabel htmlFor="history-summary-instructions">
                    Summary instructions (optional)
                  </FieldLabel>
                  <Input
                    id="history-summary-instructions"
                    value={instructions}
                    disabled={busy}
                    onChange={(event) => setInstructions(event.target.value)}
                  />
                </Field>
              )}
            </FieldGroup>
            <p>
              {matches.size} history {matches.size === 1 ? "entry" : "entries"}.
            </p>
            {history.leafId === null && <p>Current position: before the first entry.</p>}
            {history.leafId !== null && !matches.has(history.leafId) && (
              <p>
                Current position:{" "}
                {history.entries.find((entry) => entry.id === history.leafId)?.label}
                {" (outside filtered results)."}
              </p>
            )}
            {roots.length === 0 ? (
              <p>{emptyMessage}</p>
            ) : (
              <div
                ref={tree}
                className="max-h-[50vh] overflow-auto"
                onKeyDownCapture={treeKeys}
                onFocusCapture={(event) => {
                  if (!(event.target instanceof HTMLElement)) return;
                  const item = event.target.closest('[role="treeitem"]');
                  const entry = history.entries.find(
                    (candidate) => `history-${encodeURIComponent(candidate.id)}` === item?.id,
                  );
                  if (entry) {
                    selectedEntry.current = entry.id;
                  }
                }}
              >
                <TreeView aria-label="Session history">
                  {roots.map((node) => (
                    <HistoryItem
                      key={node.entry.id}
                      node={node}
                      currentId={currentId}
                      busy={busy}
                      reading={reading}
                      isExpanded={(id) => toggled.get(id) ?? searching}
                      onExpandedChange={(id, expanded) =>
                        setToggled((current) => new Map(current).set(id, expanded))
                      }
                      onCopy={(entry) => void copyHistoryText(history.sessionId, entry.id)}
                      onSelect={(entry) => {
                        selectedEntry.current = entry.id;
                        if (summarize)
                          onSelect(entry, { summarize: true, customInstructions: instructions });
                        else onSelect(entry);
                      }}
                      onEditLabel={
                        onSetLabel
                          ? (entry) => {
                              selectedEntry.current = entry.id;
                              returningEntry.current = entry.id;
                              setLabelText(entry.bookmark ?? "");
                              setEditingLabel(entry);
                            }
                          : undefined
                      }
                      onRemoveLabel={
                        onSetLabel
                          ? (entry) => {
                              selectedEntry.current = entry.id;
                              returningEntry.current = entry.id;
                              returningToHistory.current = true;
                              void onSetLabel(entry, "");
                            }
                          : undefined
                      }
                    />
                  ))}
                </TreeView>
              </div>
            )}
          </>
        )}
        <DialogFooter>
          {confirming ? (
            <>
              <Button
                ref={cancel}
                type="button"
                variant="outline"
                aria-keyshortcuts="Alt+C"
                onClick={() => onConfirm?.(false)}
              >
                Cancel
              </Button>
              <Button type="button" onClick={() => onConfirm?.(true)}>
                Replace text
              </Button>
            </>
          ) : editingLabel ? (
            <>
              <Button
                type="button"
                variant="outline"
                aria-keyshortcuts="Alt+C"
                disabled={busy}
                onClick={() => setEditingLabel(undefined)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                disabled={busy}
                onClick={() => {
                  void onSetLabel?.(editingLabel, labelText).then((saved) => {
                    if (saved) setEditingLabel(undefined);
                  });
                }}
              >
                Save label
              </Button>
            </>
          ) : (
            <>
              {summarizing && (
                <Button
                  ref={cancelSummary}
                  type="button"
                  variant="outline"
                  aria-keyshortcuts="Alt+C"
                  disabled={cancelling}
                  onClick={onCancelSummary}
                >
                  {cancelling ? "Canceling..." : "Cancel summary"}
                </Button>
              )}
              {error && !history && !loading && retry && (
                <Button type="button" onClick={retry}>
                  Retry loading history
                </Button>
              )}
              <Button ref={close} type="button" variant="outline" disabled={busy} onClick={onClose}>
                Close
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
