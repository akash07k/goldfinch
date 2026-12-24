import { useId, useRef } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { pressOnEnter } from "../../action-shortcuts";
import { isRemoteMode } from "../../platform/http";
import { BackendProjectFolder } from "../backend-project-folder";
import { providerSelectClass } from "../providers/provider-interaction";
import { useConfirmationFocus } from "../use-confirmation-focus";
import { usePackages } from "./use-packages";

export function PackageManagerDialog({
  sessionId,
  available,
  desktopAvailable,
}: {
  sessionId?: string;
  available: boolean;
  desktopAvailable: boolean;
}) {
  const manager = usePackages(sessionId, available);
  const trigger = useRef<HTMLButtonElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const install = useRef<HTMLButtonElement>(null);
  const questionId = useId();
  const warningId = useId();
  const { inspection, operation, confirm } = manager;
  const confirmationFocus = useConfirmationFocus(confirm, manager.open, title);
  const mode = manager.target.scope === "global" ? "global" : manager.target.project.kind;
  const projectBlocked = manager.target.scope === "project" && inspection?.projectTrusted !== true;
  const blocked = manager.locked || !inspection || projectBlocked;

  return (
    <>
      <Button
        ref={trigger}
        type="button"
        variant="outline"
        disabled={!available}
        onClick={manager.openDialog}
      >
        Manage Pi packages
      </Button>
      <Dialog
        open={manager.open}
        onOpenChange={(next) => {
          if (!next) {
            if (confirm) manager.setConfirm(undefined);
            else manager.close();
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
              Pi packages
            </DialogTitle>
            <DialogDescription>Manage whole packages on the selected backend.</DialogDescription>
          </DialogHeader>
          {confirm && (
            <>
              <h3 id={questionId}>
                {confirm.action === "update" ? "Update Pi packages?" : "Remove this Pi package?"}
              </h3>
              {confirm.action === "update" ? (
                <>
                  <p id={warningId}>
                    Pi updates all eligible global and trusted-project packages below, not only the
                    selected scope. Local sources and pinned npm versions are skipped.
                  </p>
                  {inspection?.packages.length ? (
                    <ul>
                      {inspection.packages.map((item, index) => (
                        <li key={`${item.scope}-${item.source}-${index}`}>
                          {item.scope === "user" ? "Global" : "Project"}: {item.source}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p>No configured packages in these scopes.</p>
                  )}
                </>
              ) : (
                <p id={warningId}>
                  Remove {confirm.source} from the selected scope. Shared package files may affect
                  other sessions or Pi processes.
                </p>
              )}
              <DialogFooter>
                <Button
                  ref={confirmationFocus.safe}
                  type="button"
                  variant="outline"
                  aria-keyshortcuts="Alt+C"
                  aria-describedby={`${questionId} ${warningId}`}
                  onClick={() => manager.setConfirm(undefined)}
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  aria-keyshortcuts={confirm.action === "update" ? "Alt+S" : undefined}
                  disabled={blocked}
                  onClick={manager.confirmAction}
                >
                  {confirm.action === "update" ? "Update packages" : "Remove package"}
                </Button>
              </DialogFooter>
            </>
          )}
          <div hidden={Boolean(confirm)} className={confirm ? "hidden" : "grid gap-4"}>
            <p>
              Packages may contain extensions, skills, prompts, themes and executable code, and may
              require external tools. Local paths refer to the backend machine.
            </p>
            <p>
              Package files are shared and may affect other sessions or Pi processes immediately.
              Reload each affected conversation using its existing reload action; sessions are not
              reloaded automatically.
            </p>
            {!available && <p>Reconnect to inspect or change packages.</p>}
            {manager.selectedChanged && <p>The selected conversation changed. Reload packages.</p>}
            {manager.connectionChanged && <p>The backend connection changed. Reload packages.</p>}
            {manager.error && <p>{manager.error}</p>}
            {manager.pollError && (
              <p>
                {manager.pollError} Package changes are disabled until operation status is
                available.
              </p>
            )}
            {manager.uncertain && (
              <p>Check the original backend and package files before reloading and retrying.</p>
            )}
            {manager.needsReload && <p>Reload package declarations before another change.</p>}
            {manager.reading && !inspection && <p>Loading package declarations...</p>}
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="package-scope">Package scope</FieldLabel>
                <NativeSelect
                  id="package-scope"
                  className={providerSelectClass}
                  value={mode}
                  disabled={manager.switchLocked}
                  onChange={(event) => {
                    const value = event.currentTarget.value;
                    if (value === "global" || value === "selected" || value === "folder")
                      manager.selectMode(value);
                  }}
                >
                  <option value="global">Global</option>
                  <option value="selected" disabled={!sessionId}>
                    Selected conversation project
                  </option>
                  <option value="folder" disabled={!manager.folder}>
                    Chosen project folder
                  </option>
                </NativeSelect>
              </Field>
              {isRemoteMode() ? (
                <BackendProjectFolder
                  id="package-backend-project-folder"
                  disabled={manager.locked}
                  selected={manager.folder}
                  onSelect={(path) => void manager.chooseFolder(path)}
                />
              ) : (
                <Field>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={manager.locked || !desktopAvailable}
                    onClick={() => void manager.chooseFolder()}
                    aria-keyshortcuts="Alt+B"
                    aria-describedby={desktopAvailable ? undefined : "package-folder-unavailable"}
                  >
                    Choose project folder
                  </Button>
                  {!desktopAvailable && (
                    <FieldDescription id="package-folder-unavailable">
                      Project folder selection requires the desktop app.
                    </FieldDescription>
                  )}
                  {manager.folder && (
                    <FieldDescription>Chosen folder: {manager.folder}</FieldDescription>
                  )}
                </Field>
              )}
              <Field>
                <FieldLabel htmlFor="package-source">Package source</FieldLabel>
                <Input
                  id="package-source"
                  value={manager.source}
                  disabled={blocked}
                  aria-describedby="package-source-description"
                  onChange={(event) => manager.setSource(event.currentTarget.value)}
                  onKeyDown={(event) => pressOnEnter(event, install.current)}
                />
                <FieldDescription id="package-source-description">
                  Enter npm:name, a Git URL, or a local file or folder path.
                </FieldDescription>
                <Button
                  ref={install}
                  type="button"
                  aria-keyshortcuts="Alt+S"
                  disabled={blocked || !manager.source.trim()}
                  onClick={manager.install}
                >
                  Install package
                </Button>
              </Field>
            </FieldGroup>
            {inspection && (
              <>
                {inspection.projectTrusted !== null && (
                  <p>
                    Project trust: {inspection.projectTrusted ? "trusted" : "not trusted"}.
                    Untrusted project declarations are not loaded.
                  </p>
                )}
                {projectBlocked && (
                  <p>
                    Trust this project before changing its packages. Use /trust in a session for
                    this folder, then reopen that session.
                  </p>
                )}
                {inspection.offline && (
                  <p>Pi is offline. Network installs and updates are unavailable.</p>
                )}
                <h3>Configured packages</h3>
                {inspection.packages.length ? (
                  <ul>
                    {inspection.packages.map((item, index) => (
                      <li key={`${item.scope}-${item.source}-${index}`}>
                        <p>
                          {item.scope === "user" ? "Global" : "Project"}: {item.source}
                        </p>
                        <p>
                          {item.installedPath
                            ? `Available at ${item.installedPath}`
                            : "Not found on the backend"}
                          .{" "}
                          {item.filtered
                            ? "Resource selections retained."
                            : "All package resources."}
                        </p>
                        {(item.scope === "user"
                          ? manager.target.scope === "global"
                          : manager.target.scope === "project") && (
                          <Button
                            type="button"
                            variant="outline"
                            disabled={blocked}
                            onClick={() =>
                              manager.setConfirm({ action: "remove", source: item.source })
                            }
                          >
                            Remove {item.source}
                          </Button>
                        )}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p>No configured packages in these scopes.</p>
                )}
                <Button
                  type="button"
                  variant="outline"
                  disabled={blocked}
                  onClick={() => manager.setConfirm({ action: "update" })}
                >
                  Review package updates
                </Button>
              </>
            )}
            {operation && (
              <section aria-labelledby="package-operation-heading">
                <h3 id="package-operation-heading">Package operation: {operation.status}</h3>
                {operation.message && <p>{operation.message}</p>}
                {operation.progress.length > 0 && (
                  <ul>
                    {operation.progress.map((line, index) => (
                      <li key={index}>{line}</li>
                    ))}
                  </ul>
                )}
              </section>
            )}
            <Button
              type="button"
              variant="outline"
              disabled={
                !available ||
                manager.busy ||
                manager.reading ||
                !manager.pollReady ||
                operation?.status === "running"
              }
              onClick={manager.reload}
            >
              Reload package declarations
            </Button>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={manager.close}>
                Close package manager
              </Button>
            </DialogFooter>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
