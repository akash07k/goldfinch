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

