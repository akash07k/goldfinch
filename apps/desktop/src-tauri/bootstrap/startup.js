"use strict";

import { finishLocalEditorQuit } from "./local-editor-quit.js";

const heading = document.getElementById("heading");
const details = document.getElementById("details");
const actions = document.getElementById("actions");
const retry = document.getElementById("retry");
const retryQuit = document.getElementById("retry-quit");
const forceQuit = document.getElementById("force-quit");
const cancelQuit = document.getElementById("cancel-quit");
const logs = document.getElementById("logs");
const settings = document.getElementById("settings");
const quit = document.getElementById("quit");
const toast = document.getElementById("startup-toast");
const toastMessage = document.getElementById("toast-message");
const dismissToast = document.getElementById("dismiss-toast");
const invoke = window.__TAURI__?.core.invoke.bind(undefined);
const connectionKey = "goldfinch.desktop.connection";

let focusPending = true;
let navigationPending = false;
let draftQuit = null;
let lastError = "";
let resetConnection = false;
let failures = 0;
const maxFailures = 30;

window.addEventListener("goldfinch:prepare-quit", (event) => {
  if (navigationPending || draftQuit !== null || typeof event.detail !== "string") return;
  draftQuit = event.detail;
  void invoke("bootstrap_draft_quit_reply", { requestId: draftQuit, error: null }).catch(
    showActionError,
  );
});
window.addEventListener("goldfinch:settle-quit", (event) => {
  const detail = event.detail;
  const id = typeof detail === "string" ? detail : detail?.id;
  if (draftQuit === null || typeof id !== "string" || !id) return;
  const active = draftQuit;
  void (async () => {
    let error = null;
    try {
      if (typeof detail === "object" && detail !== null) {
        if (typeof detail.localEndpoint !== "string")
          throw new Error("The Local backend endpoint is invalid.");
        await finishLocalEditorQuit(detail.localEndpoint, () => draftQuit === active);
      }
    } catch (failure) {
      error = failure instanceof Error ? failure.message : String(failure);
    }
    if (draftQuit !== active) return;
    await invoke("bootstrap_draft_quit_reply", { requestId: id, error });
  })().catch(showActionError);
});
window.addEventListener("goldfinch:release-quit", (event) => {
  if (event.detail === draftQuit) draftQuit = null;
});

function setText(element, text) {
  if (element.textContent === text) return false;
  element.textContent = text;
  return true;
}

function announce(message) {
  if (
    document.visibilityState === "visible" &&
    document.hasFocus() &&
    typeof document.ariaNotify === "function"
  )
    document.ariaNotify(message);
}

function showToast(message) {
  setText(toastMessage, message);
  toast.hidden = false;
}

function clearToast() {
  toast.hidden = true;
  setText(toastMessage, "");
}

function focusStartingSurface() {
  if (
    document.hasFocus() &&
    (document.activeElement === document.body || document.activeElement === heading)
  ) {
    heading.focus();
  }
}

function showActionError(error) {
  showToast(String(error));
}

// Keeps focus in the page before the focused button is hidden or disabled.
function focusHeading() {
  if (document.hasFocus()) heading.focus();
}

async function action(command, args) {
  clearToast();
  try {
    if (args === undefined) await invoke(command);
    else await invoke(command, args);
    return true;
  } catch (error) {
    showActionError(error);
    return false;
  }
}

async function render(snapshot) {
  if (snapshot.phase === "ready" && snapshot.endpoint) {
    if (navigationPending || draftQuit !== null) return;
    try {
      const endpoint = await invoke("bootstrap_open_frontend");
      if (draftQuit !== null) return;
      navigationPending = true;
      window.location.replace(endpoint);
      return;
    } catch (error) {
      if ((await invoke("bootstrap_snapshot")).phase !== "ready") return;
      throw error;
    }
  }
  navigationPending = false;
  if (snapshot.phase === "error" || snapshot.phase === "shutdown-error") {
    const shutdownError = snapshot.phase === "shutdown-error";
    setText(heading, shutdownError ? "Goldfinch could not quit" : "Goldfinch needs attention");
    setText(details, snapshot.message || "The backend stopped unexpectedly.");
    const error = `${snapshot.phase}: ${details.textContent}`;
    if (error !== lastError) showToast(details.textContent);
    lastError = error;
    actions.hidden = false;
    retry.hidden = shutdownError;
    retryQuit.hidden = !shutdownError;
    forceQuit.hidden = !shutdownError;
    cancelQuit.hidden = !shutdownError;
    retry.disabled = !snapshot.retryAllowed;
    logs.disabled = !snapshot.logsPath;
    settings.disabled = !snapshot.settingsPath;
    quit.hidden = shutdownError;
    quit.disabled = false;
    focusStartingSurface();
    focusPending = false;
    return;
  }
  const stopping = snapshot.phase === "stopping" || snapshot.phase === "stopped";
  lastError = "";
  setText(heading, stopping ? "Closing Goldfinch" : "Starting Goldfinch");
  const status = stopping ? "Waiting for the backend to stop." : "Starting Goldfinch.";
  if (setText(details, status)) announce(status);
  actions.hidden = true;
  quit.hidden = false;
  quit.disabled = snapshot.phase === "stopping";
  if (!stopping && focusPending) focusStartingSurface();
}

retry.addEventListener("click", async () => {
  if (resetConnection) {
    try {
      setText(heading, "Starting Goldfinch");
      focusHeading();
      retry.disabled = true;
      localStorage.removeItem(connectionKey);
      resetConnection = false;
      retry.textContent = "Retry or restart backend";
      await initialize();
    } catch (error) {
      showActionError(error);
    }
    return;
  }
  retry.disabled = true;
  clearToast();
  focusPending = true;
  setText(heading, "Starting Goldfinch");
  focusHeading();
  // Keeping the previous error on failure stops the next poll replacing the reason.
  if (await action("bootstrap_retry")) lastError = "";
});
retryQuit.addEventListener("click", () => {
  focusHeading();
  void action("bootstrap_quit");
});
forceQuit.addEventListener("click", () => {
  focusHeading();
  void action("bootstrap_force_quit");
});
cancelQuit.addEventListener("click", () => {
  focusHeading();
  void action("bootstrap_cancel_quit");
});
logs.addEventListener("click", () => void action("bootstrap_open_logs"));
settings.addEventListener("click", () => void action("bootstrap_open_settings"));
quit.addEventListener("click", async () => {
  focusHeading();
  quit.disabled = true;
  if (!(await action("bootstrap_quit"))) quit.disabled = false;
});
dismissToast.addEventListener("click", () => {
  clearToast();
  heading.focus();
});

async function poll() {
  try {
    await render(await invoke("bootstrap_snapshot"));
  } catch (error) {
    setText(heading, "Goldfinch could not start");
    setText(details, `Cannot continue startup: ${String(error)}`);
    if (details.textContent !== lastError) showToast(details.textContent);
    lastError = details.textContent;
    actions.hidden = false;
    retry.hidden = true;
    retryQuit.hidden = true;
    forceQuit.hidden = true;
    cancelQuit.hidden = true;
    logs.disabled = false;
    settings.disabled = true;
    quit.hidden = false;
    quit.disabled = false;
    if (focusPending) focusStartingSurface();
    focusPending = false;
    if (++failures < maxFailures) setTimeout(poll, 2000);
    return;
  }
  failures = 0;
  setTimeout(poll, 250);
}

function connectionError(error) {
  resetConnection = true;
  setText(heading, "Cannot use the saved desktop connection");
  setText(
    details,
    `The saved connection could not be used: ${String(error)}. Choose Use Local backend instead to clear it.`,
  );
  retry.textContent = "Use Local backend instead";
  retry.hidden = false;
  retry.disabled = false;
  retryQuit.hidden = true;
  forceQuit.hidden = true;
  cancelQuit.hidden = true;
  logs.disabled = true;
  settings.disabled = true;
  actions.hidden = false;
  quit.hidden = false;
  quit.disabled = false;
  focusStartingSurface();
  announce(details.textContent);
}

async function initialize() {
  let connection;
  try {
    const saved = localStorage.getItem(connectionKey);
    connection = saved === null ? null : JSON.parse(saved);
    if (saved !== null && connection === null) throw new Error("Invalid desktop connection.");
    if (connection && typeof connection === "object" && !Array.isArray(connection)) {
      const { connections: _connections, ...target } = connection;
      connection = target;
    }
  } catch (error) {
    connectionError(error);
    return;
  }
  try {
    await invoke("bootstrap_initialize", { connection });
    await poll();
  } catch (error) {
    const local =
      connection === null ||
      (typeof connection === "object" &&
        !Array.isArray(connection) &&
        connection.mode === "local" &&
        Object.keys(connection).length === 1);
    if (!local) connectionError(error);
    else {
      showActionError(error);
      await poll();
    }
  }
}

if (invoke) {
  void initialize();
} else {
  setText(heading, "Goldfinch could not start");
  setText(details, "Native startup controls are unavailable.");
  showToast(details.textContent);
  quit.disabled = true;
  focusStartingSurface();
}
