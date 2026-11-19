# User guide

Modern generation AI companion

The first conversation uses existing Pi configuration and its shared model catalog. If a selected llama.cpp model is
missing, startup refreshes its configured router's catalog, unless Pi is
offline. From conversation recovery or the llama.cpp provider in Provider
management, choose **Manage llama.cpp models** to check the configured router
and explicitly load or unload a model. Unloading requires confirmation and
may interrupt conversations using that model. When other models are loaded,
choose **Unload all and load**, **Keep loaded and load**, or **Cancel**. If
replacement loading fails or is canceled, Goldfinch can offer to restore the
previously loaded models; restoration happens only when confirmed and reports
individual outcomes.

The manager can search Hugging Face, inspect a selected model and its available
quantizations, and start a download. Search and download require explicit
actions. Search uses credentials on the backend; gated models also require
approval and credentials available to the llama.cpp server. Progress and
failures appear in the manager. Cancellation is a request, not proof that
the router stopped. Check the router before retrying an uncertain operation.
After a confirmed model change, Goldfinch attempts to refresh Pi's catalog and
reports refresh failures separately. You can also refresh the catalog without
loading a model. These actions respect Pi's offline setting. The CLI's full
`/llama` interface is not included.

Pi can retain a cached context limit for an unloaded llama.cpp model instead
of its reported trained context. In **Manage llama.cpp models**, check the
router, select the unloaded model, and choose **Load selected model**.
Goldfinch then attempts to refresh Pi's catalog; if the refresh fails, use
**Refresh Pi catalog**. A loaded model's reported runtime context can replace
the cached limit when the router provides it and no model override prevents
it. Loading and refreshing do not guarantee a correction if that metadata is
missing or overridden.

A catalog refresh alone does not update a model already selected in an open
conversation. To apply the refreshed model there, submit
`/model llama.cpp/<model-id>` in the composer. The model must be in the
current session's scope when a scope is active; use `/scoped-models` to
change the scope if needed.

Goldfinch never unloads a model automatically, but the router's resource policy
may affect other loaded models. Closing the recovery dialog does not stop a
server operation. Quitting may end observation without stopping the router; if
the outcome is unknown, check the model list after restarting before retrying.
An unloaded model may disappear from Pi's catalog until it is loaded again.

## Remote backends

Goldfinch can run a standalone backend on Windows or Linux, or expose the
Windows desktop app's Local backend, to the desktop app and desktop Chromium
browsers. Build each backend and frontend from the same source revision. Do
not run two backend processes against the same data directory.

The backend has no Goldfinch authentication. Anyone who can reach it can
access its data and run tools as the backend user. Restrict access with your
network or an authenticated proxy. A Cloudflare Tunnel alone is not
authentication, and a protected proxy does not protect an exposed backend
address.

The desktop-owned Local backend starts with network access disabled on a
fresh installation. To expose it, open **Settings**, find **Local network
access**, choose a port, and select **Enable network access**. Use one of the
displayed connection URLs to open the bundled browser frontend on a reachable
machine. The default port is `4771`; you can change it in the same section.
Goldfinch remembers the setting and shows when access is enabled. Binding or
restoration errors are reported in Settings. Disabling network access
disconnects remote frontends without stopping Local conversations.

Local network access has the same unauthenticated, unencrypted HTTP boundary
described above. Enable it only on a network you trust or protect it
appropriately. The Local backend belongs to the desktop and stops when the
user confirms desktop Quit; closing the window only hides it to the tray.

Remote desktop and browser frontends play enabled sounds on their own device.
If the browser blocks audio, select **Enable sounds** when it appears. The
Local desktop continues to use its native sound player. On direct LAN HTTP,
Goldfinch attempts a browser-supported copy; if automatic copying fails, it
opens the selected text for manual copying with Ctrl+C (Command+C on macOS).

To build on each target operating system, use Bun 1.4.5 and a Node.js
runtime compatible with the project's Vite+ toolchain. Install the locked
workspace dependencies from the repository root:

```text
bun install --frozen-lockfile
```

Then run the standalone build from the same directory:

```text
bunx --no-install vp run build:standalone
```

The output is `dist\standalone` on Windows or `dist/standalone` on Linux.
To choose another location, append `--output` and an absolute directory path.
A rebuild may overwrite files in `web`, `pi`, `sounds`, and `photon`, as well
as the backend executable, `LICENSE`, and `CREDITS.md`; these are reserved
generated paths.
Do not keep your own files there. Rebuilds preserve `data`, `config.toml`,
and unrelated files outside those paths. Older generated assets that are no
longer referenced may remain. Stop the backend before rebuilding in its
package directory.

The standalone package is separate from the desktop and portable builds.
It contains the backend executable, browser files, sounds, and Pi resources.
Copy the whole package folder to a compatible machine; it does not need a
separate Bun or Pi installation. Pi tools and extensions may still require
system tools. If that folder has already been used, copying it also copies
its `config.toml` and any backend data, including uploads and any old draft
files. Each running backend must use its own data directory.

Run the packaged backend directly. For example:

```powershell
& 'C:\GoldfinchBackend\goldfinch-backend.exe'
```

```bash
"$HOME/goldfinch-backend/goldfinch-backend"
```

By default it listens on **all IPv4 interfaces** on port `9191`. Protect
access before starting it: an unauthenticated backend may be reachable from
other machines, including through public interfaces. `0.0.0.0` is the
listening address, not the address to enter on another machine; use the
backend machine's reachable IP or hostname, for example
`http://192.168.1.50:9191`.

On first startup, Goldfinch creates `config.toml` and a `data` directory
beside the executable. It never overwrites an existing config. The file
contains editable defaults:

```toml
host = "0.0.0.0"
port = 9191
dataDir = "data"
browserOrigins = []
```

Optional `frontend` and `soundsDir` entries override packaged resource paths.
Relative paths in the file or on the command line resolve from the executable
directory, not the current working directory. Windows drive-relative paths
such as `D:data` are rejected; use an ordinary relative or absolute path.
Config values override defaults; command-line options override the file for
that run only and are not saved.
For example, `--host 127.0.0.1 --port 9292` temporarily listens only on that
machine. Restart after editing the config. Invalid or unreadable configuration
prevents startup, as does failure to create a missing config even when
`--data-dir` points elsewhere.

Goldfinch backend settings, uploads, and logs use the selected data directory.
Pi uses its existing configuration and credentials on the backend machine,
separately from that directory. Existing data in another directory is not
moved; use `--data-dir` to keep using it. Stop the backend explicitly with
Ctrl+C or a supported termination signal; shutdown may interrupt active work.
The backend cannot inspect drafts stored on frontend devices.

Use **Connections** in the main toolbar to add, edit, remove, and select
named backends. Desktop also offers **Local**. Switching reloads the frontend,
not the desktop application, and does not stop work on the backend being left.
Multiple frontends can select different conversations or share one
conversation and its live response. Each frontend has its own selection and
local drafts; shared conversation actions affect all viewers. Disconnecting
or switching one frontend does not stop the others. A send with an uncertain
outcome is not automatically repeated. Frontend and controller identifiers
coordinate connections; they do not authenticate users.

A browser remains at its original frontend address when switching backends.
Its selected backend is kept separately for each tab or window during that
browser session; named connections remain shared. That address must remain
reachable for reloads. A standalone target must
allow a different browser origin through `browserOrigins` in its config or a
separate `--browser-origin` option for each allowed HTTP or HTTPS origin,
without a path. Command-line origin options replace the configured list for
that run. The Local network listener has no configurable cross-origin
allowlist; open its own browser address instead. The embedded desktop
frontend and same-origin browser access do not need an origin option when a
proxy preserves the public Host header. If the proxy replaces Host with the
backend address, configure it to preserve the public Host or, for a
standalone backend, explicitly allow the browser origin. An origin allowlist
is not authentication.

Selection and draft text belong to the frontend, not the backend. Goldfinch
saves them in the frontend's local storage separately for each backend and
conversation. Separate browser tabs or windows have separate drafts. The
backend does not synchronize drafts between devices or recover old
backend-stored drafts; old data files are not automatically deleted.

Drafts can be restored while local storage and the frontend's identity remain
available. **Review saved local drafts** appears when saved text exists for
the current backend in this browser storage. Use it to inspect, copy, or
delete a saved draft. Copying does not send text or restore attachments.
Deleting also clears its open editor, if present, but keeps attachments.
Goldfinch reports conflicts or unconfirmed deletion rather than overwriting
newer edits. Storage failures are reported; clearing site data, losing the
device, or a failed save can lose drafts.

For an authenticated proxy, sign in through your browser. In the desktop app,
select the remote backend, open **Connections**, and choose **Sign in to
current backend**. Complete the proxy sign-in in the new window, then close
it. Its cookies use the desktop WebView profile, not your usual browser's
profile. Proxy and identity-provider behavior varies; some providers or
browser policies may prevent sign-in. An HTTPS frontend may be blocked from
using an HTTP backend, and cross-site proxy cookies may be blocked. Use
compatible HTTPS origins or open the backend's own browser address when
needed. Provider login callbacks that use loopback may also depend on which
machine runs the backend.

The browser does not provide the desktop tray, native background speech,
native folder or session-file pickers, or desktop update installation.
Remote desktop mode cannot open backend logs or settings files through the local file controls;
open them on the backend machine. Select Local before installing a desktop
update. Native background speech does not announce remote-backend events.
Background Local work can still announce itself as Local.

## Remote backend files

When using a remote backend, project folders, session import paths, and export
paths refer to the backend machine. Goldfinch cannot delete remote sessions;
stop the backend before managing its session files manually.

Attachments are selected on the frontend machine and uploaded when you send.
Unsent selections are kept in the frontend's memory and are not restored after
a reload or backend switch. Goldfinch warns before switching with attachments
and asks the browser to warn before closing or reloading with attachments,
unsaved drafts, or an unreviewed send. Browsers control whether that warning
appears; it cannot protect against a crash.
An interrupted upload can leave a completed copy on the backend; the error
identifies its upload ID and no message is sent. If send admission is
uncertain, check the conversation before retrying.

Uploaded files are stored in the `uploads` subdirectory of the backend's
`--data-dir`, in a separate folder for each upload ID. Completed uploads used
by sent, queued, or uncertain sends are retained, including images. To remove
one, first ensure no active or queued work needs it, then remove its upload
folder on the backend. Removing a file can also make a previously sent path
unavailable. The backend cleans incomplete uploads at startup and reports a
failure if cleanup cannot finish. Disk, network, model, and provider limits
can still prevent an upload or send.

## MCP servers and Pi packages

In Settings, **Manage MCP servers** edits Pi's personal configuration or a
trusted project's configuration, even without an open conversation. Choose
the selected conversation's project or a folder on the backend. Server
enablement, exposure and tool overrides are file changes, not live actions;
reload each affected conversation with `/reload` to apply them. Project
configuration cannot use provider authentication. Extension-provided servers
may appear in Pi's status but are not editable as file entries.

The same manager can refresh the selected conversation's textual MCP status
and run Pi's sign-in, sign-out and reconnect commands. These actions affect
that conversation only. The registered-tool list can retain withdrawn tools
as hidden and is not an authoritative live server-tool list. Review any
sign-in request in the conversation. The manager checks relevant file
revisions before saving, but an external write between that check and file
replacement can still be overwritten.

In Settings, **Manage Pi packages** lists personal and trusted-project package
declarations, their sources, and whether Pi finds them on the backend.
Install or remove a whole package in the chosen scope. Pi accepts npm, Git,
and local sources; local paths refer to the backend machine. Packages can
contain executable extensions, skills, prompts, and themes and may require
external tools such as Git or a package manager. Goldfinch does not need a
separate Pi installation.

**Review package updates** shows the personal and trusted-project
declarations that Pi can consider before you confirm. Pi's update applies to
both shown scopes, not just the selected scope, and skips local sources and
pinned npm versions. In offline mode, network installs and updates do not
run; removing a configured package remains available. Opening the manager
does not install packages. Pi may still install missing configured packages
when a conversation starts or reloads while online.

Package files are shared with other sessions and Pi processes and may affect
them before a reload. Use `/reload` in each affected conversation when you
want to apply changes; Goldfinch does not reload sessions automatically. If
an install or removal fails, inspect the files and declarations before
retrying because files may have changed. If an update fails with an uncertain
result, other updates may still be running. Further package operations are
blocked until the backend restarts; first check package processes and files.
Restarting alone does not establish that the earlier processes have stopped.

## Conversations and sessions

Configure a Pi model before opening a conversation. Goldfinch uses Pi's
existing configuration, credentials, resources, extensions, trust
decisions, and session history. By default these are under `~\.pi\agent`;
`PI_CODING_AGENT_DIR` can select another agent directory. Changes can affect
both Goldfinch and Pi CLI. Some tools or extensions may require external
system tools; no separate Pi installation is intended to be necessary.

New sessions use `PI_CODING_AGENT_SESSION_DIR` when set, then Pi's project or
global `sessionDir` setting, then Pi's default directory. Relative paths are
resolved from the selected project. Like Pi CLI, Goldfinch uses the project
setting before asking whether to trust project resources. Session directories
are created as needed when history is persisted. Existing history files are
not moved. Clear, fork, clone, and same-project imports use the open session's
configured directory or its working directory's Pi default; cross-project
imports use the imported project's default directory.

Use **Provider management** in the main actions toolbar or **Add provider** in
Settings to manage supported API keys and account logins without an open
conversation. The toolbar uses one Tab stop; use arrow keys to move between
its actions. The manager lists configured providers, with **Manage** for each
and **Add provider** for the full catalog. Sign-in buttons distinguish API
keys from account logins. Account sign-in may open the
system browser or ask for a code. Cancel sign-in requests cancellation; check
the result because credentials may already have changed. Close or Escape
also requests cancellation during sign-in. After it settles, Escape returns
from provider selection to the overview, then closes the manager; Close exits
the manager when no sign-in is active. Credentials use Pi's shared
authentication store, so changes also affect Pi CLI and other apps using it. A
provider may remain configured after removing its stored credential if
authentication comes from another source. **Remove stored credential** asks for
confirmation and does not revoke the credential remotely.
GitHub Copilot account sign-in uses github.com unless you choose to enter a
custom GitHub Enterprise URL. When a new device code appears, Goldfinch
focuses it if the sign-in operation is active and no other prompt needs input.
After a credential change Goldfinch refreshes the provider catalog and retained
sessions; the provider catalog refresh may use the network. A request already
in progress continues with its original settings.

By default, each newly opened conversation refreshes its Pi model catalogs in
the background. Turn off **Automatically refresh model catalogs** in Providers
settings to cancel ongoing automatic refreshes and disable new ones; turning it
back on affects subsequently opened conversations. Setting `PI_OFFLINE`, even
to an empty value, also disables automatic network refresh. Cancellation is
cooperative and cannot recall requests already sent; credential maintenance
that has begun may still finish. Cancellation is requested after 15 seconds;
timeouts and failures are reported without blocking an otherwise usable
conversation.
Pi's catalog defaults to `https://pi.dev` and receives requested provider and
model types and the Pi user agent. OpenRouter personalization may send its
configured key to its configured endpoint. Refresh may persist catalog
metadata and trigger credential maintenance. The switch does not disable
sign-in, explicit refresh, or the llama.cpp startup lookup described above.

Goldfinch does not import legacy Pi credentials from `oauth.json` or
`settings.json` `apiKeys`. It can create an empty `auth.json`; if that file
exists, a later Pi CLI startup skips its automatic legacy credential import.
If you still rely on those legacy files and `auth.json` does not yet exist,
start Pi CLI and confirm its normal import before opening Goldfinch.

If a conversation fails to start because no model is available, open provider
setup or llama.cpp model recovery from its recovery controls. After configuring
a provider or loading a model, choose **Retry opening conversation**. The
draft stays in place and is not sent automatically. Loading a model does not
change Pi's model scope or guarantee that the conversation can start.

Choose **Add provider**, then **Add independent provider** for a separate
compatible endpoint. For a selected provider, **Edit providers and models**
edits definitions and managed-model overrides; **Remove provider definition**
opens a confirmation. Saved IDs cannot be renamed. These edits use Pi's
shared `models.json`; other Pi applications see the changes. Stored
`auth.json` credentials take precedence over a configured API key. Removing a
definition does not automatically remove a stored credential or disable a
built-in or extension provider. A retained credential remains manageable even
when Pi no longer registers its provider. If Pi cannot refresh its configuration,
the manager reports the failure and allows a definition to be removed only when
the rest of the file can be preserved. Empty provider IDs require manual repair
in the indicated Pi file.
Save or discard provider and model edits before quitting or installing an
update.

Pi 1.8.0 renamed the OpenRouter chat-completions image API from
`openrouter-images` to `openrouter-chat-images`. If a custom `models.json`
image entry uses the chat-completions endpoint, update its API name manually;
`openrouter-images` now selects the `/images` endpoint. Goldfinch does not
rewrite the file.

Add models manually, or explicitly discover them from a saved compatible
endpoint. Discovery sends the resolved credential and headers to that
endpoint and does not automatically save results. Model context windows are Pi
metadata, not server capacity settings. Optional sampling defaults apply only
to supported OpenAI-compatible APIs; server support varies, and
thinking-level and request settings can override them. Additional sampling
parameters can overwrite request fields such as `model`, `messages`, or
`tools`. Reselect a model in an open conversation to apply resolved edits.
Extensions may take precedence over provider settings; their effective source
is not always known. If another application changes `models.json`, Goldfinch
reports a conflict and retains the unsaved draft.

In Settings, **Edit default model** sets or clears Pi's default provider and
model globally or for the selected conversation's project or a chosen folder.
Choose IDs from the catalog selectors or enter them manually.
Global settings are shared with other Pi applications. Project settings apply
only when Pi trusts the project; saving does not change trust and may cause Pi
to ask about trust later. The dialog shows saved and effective values and any
enabled-model restriction, using a saved trust decision or Pi's automatic trust
policy for future conversations. Session-only trust can differ. If a chosen
default is outside that restriction,
choose whether to update the relevant scope or save without changing it.
Extension models are checked using a matching open conversation's Pi runtime.
Without one, the catalog may be incomplete and a restricted scope cannot be
checked; open a conversation for that project and reload the dialog. You can
still save without changing the scope after confirming the warning. Model
availability and scope can differ in other or future conversations.
Clearing a project default restores inheritance; clearing a global default
restores Pi's automatic selection unless another scope applies. Changes affect
future conversations, not existing ones. External changes or write failures
are reported without discarding the draft.

In Settings, **Edit Pi settings** saves or clears individual Pi settings
globally, for the selected conversation's project, or for a chosen project
folder. It includes compaction and per-model limits, queue batching, transport,
images, thinking defaults and budgets, retries and timeouts, tools, shell,
codemode, branch summaries, and extension, skill and prompt paths. Enter
per-model keys as exact `provider/model` IDs. The dialog shows the saved and
effective values, their source, and trust where known. Global settings are
shared with Pi and other applications; project settings require trust.
Global resource paths are relative to the Pi agent directory, and project
paths to the project's `.pi` directory. Pi combines those paths with package
resources and their inclusion and exclusion rules. Cache warming is
global-only and can generate paid requests, including between runs in idle
mode. Provider retries may delay Pi's handling of usage-limit errors.

The dialog reports separately whether a setting was saved and applied. It can
apply queue batching and image blocking to the selected idle conversation;
other changes, or changes made while it is busy, require reopening it. Project
settings are not applied to an untrusted conversation. Other open conversations
are not changed and extensions are not automatically reloaded. Clearing a
setting restores its Pi inheritance or built-in behavior. External changes,
write failures, and uncertain outcomes leave the draft available for review.

In Settings, **Edit system prompts** edits Pi's shared `SYSTEM.md` (custom
replacement) and `APPEND_SYSTEM.md` (additional instructions) globally or
for the selected conversation's project. A trusted project file takes
precedence over its corresponding global file, even when empty. An empty
replacement falls back to Pi's default prompt; an empty append adds nothing.
Removing a file restores Pi's normal fallback. Saving a symbolic link updates
its target; removing it removes the link, not the target.

For an open conversation, **Show current system prompt** displays a read-only
snapshot from Pi. It can include private project instructions, paths, and
skills. Use **Refresh current system prompt** for a newer snapshot or **Copy
system prompt** to copy the displayed text to the clipboard. It is not inserted
into the prompt-file editor. Later runtime or provider changes can alter the
prompt actually sent.

Saving does not change project trust or automatically reload conversations.
Reload an open conversation to apply prompt changes, and reopen it after a
trust change. If the file changes externally or a write fails, Goldfinch
retains the unsaved draft for review.

Pi 1.6.1 converts the shared `showCacheMissNotices` setting to separate notice
settings when it writes settings. Pi 1.6.0 then uses its default for the old
setting, and later changes to that old setting may not carry forward to
Pi 1.6.1. Back up shared settings before upgrading if you may need to roll back.
Pi 1.7.0 no longer uses `enableInstallTelemetry`; an older Pi version may
still use a value retained in shared settings after a rollback.

Choose a working directory when prompted. It does not need to be a Git
repository. For protected Pi resources, saved directory or ancestor decisions
take precedence; otherwise Pi's global `defaultProjectTrust` applies. Its
default, `ask`, offers saved directory decisions, session-only decisions, or
trust for the parent and its descendants. Saved decisions are shared with Pi.
`always` permits protected resources without asking; `never` denies them.
A denial skips protected resources. Goldfinch does not apply `project_trust`
extension handlers. Trust is not a sandbox: tools and extensions can act on
the working directory.
`/trust` shows the saved and active decisions and can save a decision for
the current directory. Reopen affected sessions for changes to take effect.

New session and Ctrl+N open a working-directory choice, prefilled with the
current directory when available. Browse for a local folder or enter a path
on the selected remote backend, then choose Start. A directory's session-tree
menu also offers New session here. These actions create a separate session and
do not change the existing session's working directory.

The Sessions tree groups discovered Pi sessions by working directory.
Use arrow keys to browse and Enter to open a session. Search filters the
tree by directory, session name, first message, or path immediately and
announces the result after 500 milliseconds without typing. Goldfinch checks
the default and environment-selected Pi stores and project settings for known
working directories. Under Session storage, choose additional folders or enter
absolute paths, one per line, then select Save session storage. The list also
lets you remove folders; removal does not delete their sessions. Historical
Pi `--session-dir` locations are not discoverable unless they are otherwise
known or added here. Discovery errors are reported in Session storage.

Use the session context menu to rename, delete, pin, unpin, or reorder pins.
With the menu open, P pins or unpins, U moves a pin up, N moves it down, R
renames, and D deletes, when the action is available. In a directory's menu,
N starts a new session there.
Directory pins show their sessions in Pinned without assigning individual
shortcut slots. Only a session with a saved Pi message can be individually
pinned. Individual pin order determines the first ten numbered slots.
Recent groups contain up to ten visited sessions per directory; activity
groups use Pi message dates and do not determine recent shortcut order.
The All group nests sessions under their Pi parent when available; each row
shows its message count and last activity. Show session paths reveals full
paths in every group to distinguish otherwise identical sessions. A filtered
or unavailable parent leaves its matching children at the top level.

Open the Keyboard shortcuts dialog using its button, F1, or Ctrl+/,
including while editing text:

- Alt+Shift+N opens or closes Notifications; Alt+Shift+O opens Connections.
- Alt+' switches between the session tree and the last focused message heading
  or message editor.
- Ctrl+1 through Ctrl+0 open individually pinned sessions.
- Alt+Shift+1 through Alt+Shift+0 open recent sessions in visit order,
  excluding the current session.
- Ctrl+N chooses a working directory for a new session.
- Alt+B chooses the applicable file or folder, Alt+S starts the applicable
  action, and Alt+C cancels the applicable action in the active dialog or
  focused action section. Otherwise Alt+C moves to the message editor.
- Ctrl+P pins or unpins the focused directory or session.
- Delete deletes the focused session; F2 or Ctrl+Shift+U renames it.
- Ctrl+Q sends a follow-up; Alt+Q recalls queued messages to the draft.
- Ctrl+U attaches files; Alt+Shift+Up or `/tree` opens session history.
- Ctrl+Up in the editor selects the latest user message on the current branch.
- Alt+Ctrl+X quits Goldfinch from its foreground main window, with the same
  checks and warnings as tray Quit.
- Alt+Shift+Delete opens the WebView2 browser task manager.
- F4 announces session activity and queues; Shift+F4 announces model, thinking,
  and context usage. F9 repeats the latest foreground announcement or
  notification. Press the same shortcut twice within one second to read its
  details in a dialog.
- Alt+Ctrl+F9 requests a desktop-wide repeat. If the frontend cannot confirm
  the latest announcement, Goldfinch reports uncertainty instead of repeating
  potentially stale text.
- Error Toasts use assertive announcements. Press F6 to focus notifications;
  Shift+Tab returns to the previous control.
- Ctrl+L opens model selection; Alt+T cycles the available thinking levels.

If desktop feedback disconnects, use Reconnect desktop feedback in
Diagnostics. Reconnecting does not repeat feedback that may already have been
announced; F9 repeats the latest recorded announcement.

Switch sessions while responses continue in the background. An input dialog
offers Handle later; its unfinished answer stays in memory while the request
is pending, and Answer pending input reopens it. Escape asks before canceling
an unfinished answer. Background input is marked in
the tree and becomes available when its session is selected. Opened session
runtimes remain in memory until Goldfinch exits or releases them for deletion,
and are reused on revisit.
Detected external changes are reported; a restart may be needed before
reopening a retained session safely.

