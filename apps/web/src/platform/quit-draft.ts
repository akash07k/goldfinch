import { finishLocalEditorQuit } from "../../../desktop/src-tauri/bootstrap/local-editor-quit.js";
import { apiUrl, isRemoteMode } from "./http";
import { randomId } from "./random-id";

export type AttachmentDraft = { cwd: string; sessionFile: string; count: number };
type QuitEditor = {
  prepare: () => Promise<void | AttachmentDraft>;
  settle: () => Promise<void>;
  switch?: () => Promise<void>;
};
type QuitReply = (
  requestId: string,
  error: string | null,
  attachments: AttachmentDraft[],
  localDrafts?: number,
) => Promise<void>;

const editors = new Set<QuitEditor>();
let request: string | undefined;
let switchSettled = false;
const listeners = new Set<() => void>();

export class UnsavedDraftError extends Error {
  readonly attachment?: AttachmentDraft;

  constructor(cause: unknown, attachment?: AttachmentDraft) {
    super(cause instanceof Error ? cause.message : "Cannot save the draft.", { cause });
    this.attachment = attachment;
  }
}

export function subscribeQuitDraft(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function isQuitDraftPaused() {
  return request !== undefined;
}

export function isBackendSwitchSettled() {
  return switchSettled;
}

export function registerQuitDraft(control: QuitEditor) {
  editors.add(control);
  return () => {
    editors.delete(control);
  };
}

function release(requestId: string) {
  if (request !== requestId) return;
  request = undefined;
  switchSettled = false;
  listeners.forEach((listener) => listener());
}

async function runChecks(controls: QuitEditor[], action: "prepare" | "settle" | "switch") {
  return Promise.allSettled(
    controls.map(async (control) =>
      action === "switch"
        ? control.switch
          ? control.switch()
          : control.prepare()
        : control[action](),
    ),
  );
}

export function startBackendSwitch() {
  if (request !== undefined) throw new Error("Another transition is already in progress.");
  const id = `backend-switch:${randomId()}`;
  request = id;
  listeners.forEach((listener) => listener());
  const controls = [...editors];
  let prepared = false;
  let preparing = false;
  let settling = false;
  let settled = false;
  let unsaved: UnsavedDraftError[] = [];

  function assertActive() {
    if (request !== id) throw new Error("Backend switch was canceled.");
  }

  return {
    async prepare() {
      assertActive();
      if (preparing || prepared)
        throw new Error("Backend switch preparation is already in progress.");
      preparing = true;
      try {
        const results = await runChecks(controls, "prepare");
        assertActive();
        const failures = results.flatMap((result) =>
          result.status === "rejected" ? [result.reason] : [],
        );
        const blocked = failures.find((failure) => !(failure instanceof UnsavedDraftError));
        if (blocked !== undefined) throw blocked;
        unsaved = failures.filter(
          (failure): failure is UnsavedDraftError => failure instanceof UnsavedDraftError,
        );
        const attachments = results.flatMap((result) =>
          result.status === "fulfilled" && result.value ? [result.value] : [],
        );
        for (const failure of unsaved) if (failure.attachment) attachments.push(failure.attachment);
        prepared = true;
        return { attachments, unsavedDrafts: unsaved.map((failure) => failure.message) };
      } catch (failure) {
        release(id);
        throw failure;
      } finally {
        preparing = false;
      }
    },
    async settle(discardUnsaved: boolean) {
      assertActive();
      if (!prepared) throw new Error("Prepare the backend switch first.");
      if (settling || settled) throw new Error("Backend switch settlement is already in progress.");
      if (unsaved.length && !discardUnsaved) throw unsaved[0];
      settling = true;
      try {
        const results = await runChecks(controls, "switch");
        assertActive();
        const failure = results.find(
          (result) =>
            result.status === "rejected" &&
            !(discardUnsaved && result.reason instanceof UnsavedDraftError),
        );
        if (failure?.status === "rejected") throw failure.reason;
        settled = true;
        switchSettled = true;
      } finally {
        settling = false;
      }
    },
    cancel() {
      release(id);
    },
  };
}

export function installQuitDraftBridge(reply: QuitReply, countLocalDrafts?: () => Promise<number>) {
  let preparedEditors: QuitEditor[] = [];

  async function checkEditors(action: "prepare" | "settle" | "switch") {
    const results = await runChecks(preparedEditors, action);
    const failed = results.find((result) => result.status === "rejected");
    if (failed?.status === "rejected") throw failed.reason;
    return results.flatMap((result) =>
      result.status === "fulfilled" && result.value ? [result.value] : [],
    );
  }

  function acknowledge(
    requestId: string,
    activeRequest: string,
    check: () => Promise<AttachmentDraft[]>,
    inspectLocalDrafts = false,
  ) {
    void (async () => {
      let error: string | null = null;
      let attachments: AttachmentDraft[] = [];
      let localDrafts: number | undefined;
      try {
        attachments = await check();
        if (inspectLocalDrafts && countLocalDrafts) localDrafts = await countLocalDrafts();
      } catch (failure) {
        error = failure instanceof Error ? failure.message : "Cannot save the draft.";
        if (failure instanceof UnsavedDraftError) error = `The draft was not saved. ${error}`;
      }
      if (request !== activeRequest) return;
      try {
        if (localDrafts === undefined) await reply(requestId, error, attachments);
        else await reply(requestId, error, attachments, localDrafts);
      } catch (failure) {
        console.error("Cannot acknowledge the Quit draft check.", failure);
      }
    })();
  }

  function prepare(event: Event) {
    const requestId: unknown = (event as CustomEvent<unknown>).detail;
    if (typeof requestId !== "string" || !requestId) return;
    if (request !== undefined) {
      if (request.startsWith("backend-switch:")) {
        void reply(requestId, "A backend switch is in progress.", []).catch((failure) =>
          console.error("Cannot acknowledge the Quit draft check.", failure),
        );
      }
      return;
    }
    request = requestId;
    listeners.forEach((listener) => listener());
    preparedEditors = [...editors];
    acknowledge(requestId, requestId, () => checkEditors("prepare"), true);
  }

  function settle(event: Event) {
    const detail: unknown = (event as CustomEvent<unknown>).detail;
    const requestId =
      typeof detail === "object" && detail !== null && "id" in detail ? detail.id : detail;
    if (typeof requestId !== "string" || !requestId || request === undefined) return;
    const activeRequest = request;
    acknowledge(requestId, activeRequest, async () => {
      const attachments = await checkEditors(isRemoteMode() ? "switch" : "settle");
      if (request !== activeRequest) throw new Error("Quit was canceled.");
      const localEndpoint =
        typeof detail === "object" && detail !== null && "localEndpoint" in detail
          ? detail.localEndpoint
          : undefined;
      if (localEndpoint !== undefined && typeof localEndpoint !== "string")
        throw new Error("The Local backend endpoint is invalid.");
      if (!isRemoteMode() || localEndpoint !== undefined) {
        await finishLocalEditorQuit(localEndpoint ?? apiUrl(""), () => request === activeRequest);
      }
      return attachments;
    });
  }

  function cancel(event: Event) {
    const requestId: unknown = (event as CustomEvent<unknown>).detail;
    if (typeof requestId === "string" && request === requestId) {
      release(requestId);
      preparedEditors = [];
    }
  }

  window.addEventListener("goldfinch:prepare-quit", prepare);
  window.addEventListener("goldfinch:settle-quit", settle);
  window.addEventListener("goldfinch:release-quit", cancel);
  return () => {
    window.removeEventListener("goldfinch:prepare-quit", prepare);
    window.removeEventListener("goldfinch:settle-quit", settle);
    window.removeEventListener("goldfinch:release-quit", cancel);
    if (request !== undefined) release(request);
    preparedEditors = [];
  };
}
