import { useId, useLayoutEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { NativeSelect } from "@/components/ui/native-select";
import { isRemoteMode } from "../../platform/http";
import { useDeferredInput } from "../../inputs/deferred-input-context";
import { BackendProjectFolder } from "../backend-project-folder";
import { providerSelectClass } from "../providers/provider-interaction";
import { focusIfLost, useConfirmationFocus } from "../use-confirmation-focus";
import { McpServerEditor } from "./mcp-server-editor";
import { McpSessionPanel } from "./mcp-session-panel";
import { useMcpConfig } from "./use-mcp-config";

export function McpManagerDialog({
  sessionId,
  available,
  desktopAvailable,
}: {
  sessionId?: string;
  available: boolean;
  desktopAvailable: boolean;
}) {
  const editor = useMcpConfig(sessionId, available);
  const deferredInput = useDeferredInput();
  const pendingInput = deferredInput?.pending;
  const authorization =
    pendingInput?.sessionId === sessionId ? pendingInput?.mcpAuthorizationUrl : undefined;
  const trigger = useRef<HTMLButtonElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const serverName = useRef<HTMLInputElement>(null);
  const editorOpener = useRef<HTMLButtonElement>(null);
  const draftOpener = useRef<HTMLButtonElement>(null);
  const wasEditing = useRef(false);
  const editorHeading = useRef<HTMLHeadingElement>(null);
  const questionId = useId();
  const warningId = useId();
  const { state, draft, confirm } = editor;
  const mode = editor.target.scope === "global" ? "global" : editor.target.project.kind;
  const unavailable = !available || editor.busy || editor.sessionBusy;
  const locked = unavailable || editor.dirty || editor.needsReload;
  const stale = editor.selectedChanged || editor.connectionChanged || editor.needsReload;
  const projectBlocked = editor.target.scope === "project" && state?.projectTrusted !== true;

  function openEditor(opener: HTMLButtonElement, open: () => void) {
    editorOpener.current = document.activeElement === opener ? opener : null;
    draftOpener.current = opener;
    open();
  }

  useLayoutEffect(() => {
    const opener = editorOpener.current;
    if (!draft || !opener) return;
    editorOpener.current = null;
    if (document.activeElement === opener || document.activeElement === document.body)
      (draft.isNew ? serverName : editorHeading).current?.focus();
  }, [draft]);

  useLayoutEffect(() => {
    if (editor.nameError) serverName.current?.focus();
  }, [editor.nameError]);

  // Runs before the confirmation effect so a discarded draft returns to its own opener.
  useLayoutEffect(() => {
    if (!draft && editor.open && wasEditing.current)
      focusIfLost(draftOpener.current, title.current);
    wasEditing.current = Boolean(draft) && editor.open;
  }, [draft, editor.open]);

  const confirmationFocus = useConfirmationFocus(confirm, editor.open, title);

  return (
    <>
      <Button
        ref={trigger}
        type="button"
        variant="outline"
        disabled={!available}
        onClick={editor.openDialog}
      >
        Manage MCP servers
      </Button>
      <Dialog
        open={editor.open}
        onOpenChange={(next) => {
          if (!next && !editor.sessionBusy) {
            if (confirm) editor.setConfirm(undefined);
            else editor.close();
          }
        }}
      >
        <DialogContent
          initialFocus={title}
          finalFocus={trigger}
          showCloseButton={false}
          className="max-h-[calc(100vh-2rem)] overflow-y-auto"
          onFocusCapture={confirmationFocus.onFocusCapture}
        >
          <DialogHeader>
            <DialogTitle ref={title} tabIndex={-1}>
              MCP servers
            </DialogTitle>
            <DialogDescription>
              Edit backend configuration or use Pi's commands for the selected conversation.
            </DialogDescription>
          </DialogHeader>
          {confirm && (
            <>
              <h3 id={questionId}>
                {confirm === "remove"
                  ? "Remove this server configuration?"
                  : "Discard the MCP draft?"}
              </h3>
              <p id={warningId}>
                {confirm === "remove"
                  ? `Remove ${draft?.name} from the selected configuration file. This does not immediately change running conversations.`
                  : "Copy anything you want to keep before continuing."}
              </p>
              <DialogFooter>
                <Button
                  ref={confirmationFocus.safe}
                  type="button"
                  aria-keyshortcuts="Alt+C"
                  aria-describedby={`${questionId} ${warningId}`}
                  onClick={() => editor.setConfirm(undefined)}
                >
                  {confirm === "remove" ? "Cancel" : "Keep editing"}
                </Button>
                <Button type="button" variant="destructive" onClick={editor.discard}>
                  {confirm === "remove" ? "Remove server" : "Discard draft"}
                </Button>
              </DialogFooter>
            </>
          )}
          <div hidden={Boolean(confirm)} className={confirm ? "hidden" : "grid gap-4"}>
            <p>
              Changes affect files on the backend. Reload each affected conversation using its
              existing reload action; no session is reloaded automatically. Extension-provided
              servers may appear in Pi's status but are not editable as file entries here.
            </p>
            <p>
              The global file and any relevant trusted-project file are checked for changes before
              replacement. An external change between that check and replacement can still be
              overwritten.
            </p>
            {!available && <p>Reconnect before saving. Your draft is retained.</p>}
            {editor.selectedChanged && (
              <p>The selected conversation changed. Reload configuration before saving.</p>
            )}
            {editor.connectionChanged && (
              <p>The backend connection changed. Reload configuration before saving.</p>
            )}
            {editor.error && <p>{editor.error}</p>}
            {editor.notice && <p>{editor.notice}</p>}
            {editor.reading && !state && <p>Loading MCP configuration...</p>}
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="mcp-config-scope">Configuration scope</FieldLabel>
                <NativeSelect
                  id="mcp-config-scope"
                  className={providerSelectClass}
                  value={mode}
                  // Stays enabled while loading so it keeps focus; a newer choice replaces the read.
                  disabled={
                    !available ||
                    editor.sessionBusy ||
                    (editor.busy && !editor.reading) ||
                    editor.dirty ||
                    editor.needsReload
                  }
                  onChange={(event) => {
                    const value = event.currentTarget.value;
                    if (value === "global" || value === "selected" || value === "folder")
                      editor.selectMode(value);
                  }}
                >
                  <option value="global">Global</option>
                  <option value="selected" disabled={!sessionId}>
                    Selected conversation project
                  </option>
                  <option value="folder" disabled={!editor.folder}>
                    Chosen project folder
                  </option>
                </NativeSelect>
              </Field>
              {isRemoteMode() ? (
                <BackendProjectFolder
                  id="mcp-backend-project-folder"
                  disabled={locked}
                  selected={editor.folder}
                  onSelect={(path) => void editor.chooseFolder(path)}
                />
              ) : (
                <Field>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={locked || !desktopAvailable}
                    onClick={() => void editor.chooseFolder()}
                    aria-keyshortcuts="Alt+B"
                    aria-describedby={desktopAvailable ? undefined : "mcp-folder-unavailable"}
                  >
                    Choose project folder
                  </Button>
                  {!desktopAvailable && (
                    <p id="mcp-folder-unavailable">
                      Project folder selection requires the desktop app.
                    </p>
                  )}
                  {editor.folder && <p>Chosen folder: {editor.folder}</p>}
                </Field>
              )}
            </FieldGroup>
            {state && (
              <>
                <p>Global file: {state.personalPath}</p>
                {state.projectPath && <p>Project file: {state.projectPath}</p>}
                {state.projectPath && (
                  <p>
                    Project trust: {state.projectTrusted ? "trusted" : "not trusted"}. Project files
                    require trust and cannot use provider authentication.
                  </p>
                )}
                {projectBlocked && (
                  <p>
                    Trust this project before editing its MCP configuration. Use /trust in a session
                    for this folder, then reopen that session.
                  </p>
                )}
                <h3>
                  Servers in {editor.target.scope === "global" ? "global" : "project"} configuration
                </h3>
                {editor.serverNames.length ? (
                  <ul>
                    {editor.serverNames.map((name) => (
                      <li key={name}>
                        <Button
                          type="button"
                          variant="outline"
                          disabled={locked || stale || projectBlocked}
                          onClick={(event) =>
                            openEditor(event.currentTarget, () => editor.edit(name))
                          }
                        >
                          Edit {name}
                        </Button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p>No server entries in this scope.</p>
                )}
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    disabled={locked || stale || projectBlocked}
                    onClick={(event) => openEditor(event.currentTarget, () => editor.add("stdio"))}
                  >
                    Add stdio server
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={locked || stale || projectBlocked}
                    onClick={(event) => openEditor(event.currentTarget, () => editor.add("http"))}
                  >
                    Add HTTP server
                  </Button>
                  {editor.target.scope === "project" && (
                    <Button
                      type="button"
                      variant="outline"
                      disabled={locked || stale || projectBlocked}
                      onClick={(event) =>
                        openEditor(event.currentTarget, () => editor.add("override"))
                      }
                    >
                      Add global server override
                    </Button>
                  )}
                </div>
              </>
            )}
            {draft && (
              <section aria-labelledby="mcp-edit-heading">
                <h3 id="mcp-edit-heading" ref={editorHeading} tabIndex={-1}>
                  {draft.isNew ? "New server configuration" : `Editing ${draft.name}`}
                </h3>
                <McpServerEditor
                  key={draft.isNew ? "new" : draft.name}
                  name={draft.name}
                  text={draft.text}
                  isNew={draft.isNew}
                  disabled={unavailable}
                  nameError={editor.nameError?.message}
                  nameRef={serverName}
                  onName={editor.setName}
                  onText={(text) =>
                    editor.setDraft((previous) => previous && { ...previous, text })
                  }
                />
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    aria-keyshortcuts="Alt+S"
                    disabled={unavailable || stale || projectBlocked}
                    onClick={editor.save}
                  >
                    Save server
                  </Button>
                  {!draft.isNew && (
                    <Button
                      type="button"
                      variant="destructive"
                      disabled={unavailable || stale || projectBlocked}
                      onClick={editor.remove}
                    >
                      Remove server
                    </Button>
                  )}
                  <Button
                    type="button"
                    variant="outline"
                    disabled={unavailable || editor.needsReload}
                    onClick={editor.cancelDraft}
                  >
                    Close server editor
                  </Button>
                </div>
              </section>
            )}
            {(editor.dirty || editor.needsReload) && (
              <p>Save or discard this draft before changing scope.</p>
            )}
            <Button type="button" variant="outline" disabled={unavailable} onClick={editor.reload}>
              Reload MCP configuration
            </Button>
            {editor.sessionBusy && authorization && (
              <p>
                <a href={authorization} target="_blank" rel="noopener noreferrer">
                  Open MCP sign-in page
                </a>
              </p>
            )}
            {editor.sessionBusy && pendingInput && pendingInput.sessionId === sessionId && (
              <Button type="button" onClick={pendingInput.resume}>
                Answer pending input
              </Button>
            )}
            <McpSessionPanel
              sessionId={sessionId}
              available={available && !editor.busy}
              onBusyChange={editor.setSessionBusy}
            />
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={editor.busy || editor.sessionBusy}
                onClick={editor.close}
              >
                Close MCP manager
              </Button>
            </DialogFooter>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
