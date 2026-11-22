import type { SessionManager } from "@earendil-works/pi-coding-agent";
import { persistSessionHistory } from "../../../sessions/session-persistence";

export function persistShellHistory(manager: SessionManager, existedAtOpen: boolean) {
  persistSessionHistory(manager, existedAtOpen, "shell");
}
