import type { BackendControl } from "contracts";

type QuitState = Extract<BackendControl, { type: "quit-state" }>;

const maxQuitBytes = 16 * 1024;
const size = (state: QuitState) => Buffer.byteLength(JSON.stringify(state), "utf8");

export function boundedQuitState(state: QuitState): QuitState {
  if (size(state) <= maxQuitBytes) return state;
  const { sessions, drafts, ...rest } = state;
  const result: QuitState = {
    ...rest,
    sessions: [],
    drafts,
    ...(sessions.length
      ? {
          omitted: {
            sessions: sessions.length,
            queued: sessions.filter((session) => session.queued).length,
          },
        }
      : {}),
  };
  if (size(result) > maxQuitBytes && drafts.status === "error") {
    result.drafts = {
      status: "error",
      message: `${Array.from(drafts.message).slice(0, 1024).join("")} [Details shortened.]`,
    };
  }
  for (const session of sessions) {
    result.sessions.push(session);
    if (result.omitted) {
      result.omitted.sessions--;
      if (session.queued) result.omitted.queued--;
    }
    if (size(result) > maxQuitBytes) {
      result.sessions.pop();
      if (result.omitted) {
        result.omitted.sessions++;
        if (session.queued) result.omitted.queued++;
      }
      break;
    }
  }
  if (result.omitted?.sessions === 0) delete result.omitted;
  return result;
}
