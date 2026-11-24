async function requestJson(endpoint, path, failure, options) {
  const response = await fetch(`${endpoint}${path}`, options);
  if (!response.ok) {
    const body = await response.json().catch(() => undefined);
    const message = body?.error?.message;
    throw new Error(
      typeof message === "string" ? message : `${failure} (HTTP ${response.status}).`,
    );
  }
  return response.json();
}

export async function finishLocalEditorQuit(endpoint, isActive) {
  const match = endpoint.match(/^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})$/u);
  if (!match || Number(match[1]) > 65535) throw new Error("The Local backend endpoint is invalid.");
  if (!isActive()) throw new Error("Quit was canceled.");
  const result = await requestJson(
    endpoint,
    "/api/conversation/editor/quit-token",
    "Cannot check Local Quit",
  );
  if (!result || typeof result.token !== "string" || !result.token)
    throw new Error("Invalid Quit token.");
  if (!isActive()) throw new Error("Quit was canceled.");
  const finished = await requestJson(
    endpoint,
    "/api/conversation/editor/finish-quit",
    "Cannot finish Local extension editor updates",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: result.token }),
    },
  );
  if (!finished || finished.ok !== true) throw new Error("Invalid conversation action result");
}
