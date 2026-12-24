import { useLayoutEffect, useRef, useState } from "react";
import type { McpSessionAction, McpSessionResult } from "contracts";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { announceForeground } from "../../feedback/foreground-announcement";
import { toastForeground } from "../../feedback/foreground-toast";
import { captureRequestOwner, HttpError } from "../../platform/http";
import { runMcpAction } from "./mcp-api";

type Action = McpSessionAction["action"];

export function McpSessionPanel({
  sessionId,
  available,
  onBusyChange,
}: {
  sessionId?: string;
  available: boolean;
  onBusyChange: (busy: boolean) => void;
}) {
  const [server, setServer] = useState("");
  const [result, setResult] = useState<McpSessionResult>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const pending = useRef(false);
  const selected = useRef(sessionId);

  useLayoutEffect(() => {
    selected.current = sessionId;
  }, [sessionId]);

  async function run(action: Action) {
    if (!sessionId || !available || pending.current) return;
    const ownerIsCurrent = captureRequestOwner();
    const original = sessionId;
    pending.current = true;
    setBusy(true);
    onBusyChange(true);
    setMessage("");
    announceForeground("MCP action in progress.");
    try {
      const request: McpSessionAction =
        action === "status"
          ? { sessionId: original, action }
          : { sessionId: original, action, ...(server ? { server } : {}) };
      const next = await runMcpAction(request);
      if (!ownerIsCurrent() || selected.current !== original) {
        setResult(undefined);
        const message =
          "The conversation or connection changed. Check the original session's MCP state.";
        setMessage(message);
        toastForeground(message, "warning");
        return;
      }
      setResult(next);
      if (!next.notices.length) {
        // Pi reports nothing when its server picker is cancelled.
        setMessage("MCP action cancelled. Nothing changed.");
        announceForeground("MCP action cancelled.");
      } else if (next.notices.some((notice) => notice.level === "error"))
        toastForeground("MCP action failed. See the result for details.", "error");
      else announceForeground(action === "status" ? "MCP status updated." : "MCP action finished.");
    } catch (error) {
      setResult(undefined);
      const known = error instanceof HttpError && error.status >= 400 && error.status < 500;
      const detail = error instanceof Error ? error.message : "The MCP action failed.";
      const text =
        known && ownerIsCurrent() && selected.current === original
          ? detail
          : `${detail} The result may be uncertain; check the original session before retrying.`;
      setMessage(text);
      toastForeground(text, "error");
    } finally {
      pending.current = false;
      setBusy(false);
      onBusyChange(false);
    }
  }

  const disabled = !available || !sessionId || busy;
  const invalidServer = /\s/u.test(server);
  const visibleResult = result?.sessionId === sessionId ? result : undefined;
  return (
    <section aria-labelledby="mcp-session-heading">
      <h3 id="mcp-session-heading">Selected conversation MCP status</h3>
      <p>
        Actions affect only the selected conversation. Other conversations require their own reload.
        Pi reports status as text; refresh it to see changes.
      </p>
      {!sessionId && <p>Open a conversation to view status or run MCP actions.</p>}
      <FieldGroup>
        <Field data-invalid={invalidServer || undefined}>
          <FieldLabel htmlFor="mcp-action-server">
            Server for sign-in, sign-out or reconnect
          </FieldLabel>
          <Input
            id="mcp-action-server"
            value={server}
            disabled={disabled}
            aria-invalid={invalidServer || undefined}
            aria-describedby="mcp-action-server-help"
            onChange={(event) => setServer(event.currentTarget.value)}
          />
          <FieldDescription id="mcp-action-server-help">
            Leave blank to let Pi choose. Pi commands cannot address server names containing spaces.
          </FieldDescription>
        </Field>
      </FieldGroup>
      <div className="flex flex-wrap gap-2">
        <Button type="button" disabled={disabled} onClick={() => void run("status")}>
          Refresh MCP status
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={disabled || invalidServer}
          onClick={() => void run("login")}
        >
          Sign in
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={disabled || invalidServer}
          onClick={() => void run("logout")}
        >
          Sign out
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={disabled || invalidServer}
          onClick={() => void run("reconnect")}
        >
          Reconnect MCP server
        </Button>
      </div>
      {busy && <p>MCP action in progress. Sign-in may request input in the conversation.</p>}
      {message && <p>{message}</p>}
      {visibleResult && (
        <>
          <h4>Pi status and action results</h4>
          {visibleResult.notices.map((notice, index) => (
            <p key={`${index}-${notice.level}`} className="whitespace-pre-wrap">
              {notice.level}: {notice.message}
            </p>
          ))}
          <h4>Registered tools</h4>
          <p>
            This registry can retain withdrawn tools as hidden. It is not a live list of server
            tools.
          </p>
          {visibleResult.tools.length ? (
            <ul>
              {visibleResult.tools.map((tool) => (
                <li key={tool.name}>
                  {tool.name} ({tool.exposure}){tool.namespace ? `, ${tool.namespace}` : ""}:{" "}
                  {tool.description}
                </li>
              ))}
            </ul>
          ) : (
            <p>No MCP tools are registered in this conversation.</p>
          )}
        </>
      )}
    </section>
  );
}
