import type { ConversationState } from "contracts";

export function sendAvailability(
  session: ConversationState["session"],
  connected: boolean,
  editable: boolean,
  paused: boolean,
) {
  const canSend = session ? (session.canSend ?? session.idle) : false;
  const available =
    !paused &&
    editable &&
    connected &&
    session?.status === "ready" &&
    canSend &&
    !session.inputs.length;
  let unavailable = "";
  if (!connected) unavailable = "Disconnected. Your draft is kept.";
  else if (!editable || !session || session.status !== "ready")
    unavailable = "Sending is unavailable. Your draft is kept.";
  else if (!canSend || session.inputs.length)
    unavailable = "The conversation is busy. Your draft is kept.";
  return { available, unavailable };
}
