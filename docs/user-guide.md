# User guide

Goldfinch provides desktop and Android interfaces for AI agents and harnesses.
It currently supports Pi, with plans to support others.

The first conversation uses the selected backend Pi profile and its model
catalog. To add or change a provider, see
[Providers and settings](#providers-and-settings). If you are not setting up a
remote backend, skip to
[Conversations and sessions](#conversations-and-sessions).

## Android app

The Android app requires Android 16 or newer and a running Goldfinch backend.
Enter its reachable HTTP or HTTPS address and select **Connect**. On Android
17, allow local-network access when prompted if the backend is on your local
network. Workspace paths refer to the backend machine; folder-free chats are
not available in the Android app.

The backend has no Goldfinch authentication, and HTTP is unencrypted. Anyone
who can reach it can access its data and run tools as the backend user. Use a
trusted network or an appropriately protected connection.

Use **Sessions** to open or create a conversation. Open a message to read its
full text; use **Older messages**, **Newer messages**, and **Latest messages**
to navigate transcript history. Copy actions cover the selected loaded
response. Use **Steer**, **Follow-up**, **Stop**, and the pending message
controls while a response is running. Respond to supported inputs, including
project trust, from **Open requests**; use the web frontend for unsupported
requests.

**Notifications** shows pending inputs and shared history inside the app; it
does not deliver Android system notifications while the app is absent.
**App Info** provides a copyable diagnostic summary. Drafts are stored on the
device per backend and conversation, not synchronized with the backend. If a
send might have succeeded, review the refreshed conversation before deciding
whether to send again. If a session is unavailable, open **Sessions**, then
**Saved local drafts** to copy saved text into another conversation. The list
includes drafts for other backends and does not determine whether text was
already sent.

Before submission, question attempts, including their context and answers, are
saved in app-private device preferences so an uncertain submission can be
retried with the same answer. Use **Done** to dismiss a result, or **Retry same
submission** to check an uncertain outcome. **Forget saved submission**
removes the local record without resolving the outcome. The app excludes these
preferences from Android backup and device transfer; an unfinished,
unsubmitted question draft is not restored.

## Remote backends

Goldfinch can run a standalone backend on Windows or Linux. The Windows desktop
app can also share its Local backend. The desktop app and desktop Chromium
browsers can connect to either one. Use a backend and frontend from the same
release or source revision. Do not run two backend processes against the same
data directory.

Releases include standalone backend packages for Windows x64 and Linux x64.
See [Updating a standalone backend](#updating-a-standalone-backend) for where
to download them, or build one yourself as described below.

The backend can serve JavaScript and CSS assets compressed with gzip when the
browser accepts it.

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
If the new port cannot be opened, network access remains disabled until you
choose a working port.
Goldfinch remembers the setting and shows when access is enabled and how many
clients are connected. Binding or
restoration errors are reported in Settings. A setting that fails to start
stays saved and is tried again at the next start; select **Disable network
access** to turn it off. Disabling network access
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

To build a standalone package, see
[Standalone build](development.md#standalone-build).

The standalone package is separate from the desktop and portable builds.
It contains the backend executable, browser files, sounds, and Pi resources.
Copy the whole package folder to a compatible machine; it does not need a
separate Bun or Pi installation. Pi tools and extensions may still require
system tools. If that folder has already been used, copying it also copies
its `config.toml` and backend data, including uploads and other stored files.
Each running backend must use its own data directory.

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

Optional `frontend` and `soundsDir` entries override packaged resource paths,
as do the `--frontend` and `--sounds-dir` options.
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
The backend prints the log folder for the current run when it starts.
By default Pi uses its shared configuration and credentials on the backend
machine, separately from that directory. A Goldfinch-managed Pi profile is
stored in the data directory instead. Existing data in another directory is not
moved; use `--data-dir` to keep using it. Stop the backend explicitly with
Ctrl+C or a supported termination signal; shutdown may interrupt active work.
The backend cannot inspect drafts stored on frontend devices.

Use **Tools**, then **Connections**, to add, edit, remove, and select
named backends. Desktop also offers **Local**. Switching reloads the frontend,
not the desktop application, and does not stop work on the backend being left.
Multiple frontends can select different sessions or share one conversation
and its live response. Each frontend has its own selection and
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
allowlist; open its own browser address instead, using an IP address or a
local hostname. The embedded desktop frontend does not need an origin option.
Same-origin browser access does not need one when a proxy preserves the public
Host header and that host is an IP address, a name without dots, or a name
ending in `.localhost`, `.local`, `.lan`, `.home.arpa`, `.internal`, or
`.ts.net`. Host must match the host in the browser's address, so a proxy that
replaces it, even with another name that meets these rules, is refused. In that
case, or for any other hostname, explicitly allow the browser origin on a
standalone backend. An origin allowlist is not authentication.

Selection and draft text belong to the frontend, not the backend. Goldfinch
saves them in the frontend's local storage separately for each backend and
session. Separate browser tabs or windows have separate drafts. The
backend does not synchronize drafts between devices.

When the local desktop reopens, it restores its saved selection when available.
If there is no current or saved selection, it tries the most recently visited
local session. Opening still requires any applicable workspace trust and
reports failures.

Drafts can be restored while local storage and the frontend's identity remain
available. **Review saved local drafts** appears when saved text exists for
the current backend in this browser storage. Use it to inspect, copy, or
delete a saved draft. Copying does not send text or restore attachments.
Deleting also clears its open editor, if present, but keeps attachments.
Goldfinch reports conflicts or unconfirmed deletion rather than overwriting
newer edits. Storage failures are reported; clearing site data, losing the
device, or a failed save can lose drafts.

For an authenticated proxy, sign in through your browser. In the desktop app,
select the remote backend, open **Tools**, then **Connections**, and choose **Sign in to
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

### Updating a standalone backend

Open **Tools**, **Updates**, then **Connected backend updates**, to check a standalone
backend for a newer package. Goldfinch also checks when the connection becomes
available. An automatic check that finds an update produces a local notice;
an available update is also indicated on **Updates**. The dialog shows the
selected release notes, when available, and links to the complete changelog.
Opening the dialog does not repeat the check.
Checks consider the most recent 100 GitHub releases. The stable-only or
prerelease-inclusive choice is shared by connected clients and resets when the
backend restarts: a prerelease installation includes prereleases by default,
while a stable installation does not. A desktop-owned backend updates with its
desktop instead. When connected to Local, use **Desktop updates** to update
both the desktop and its local backend.

Standalone packages are updated manually. Download the matching Windows x64
ZIP or Linux x64 tarball from [Goldfinch releases](https://github.com/akash07k/goldfinch/releases).
Choose a stable release or a prerelease as appropriate for your installation.
Packages are unsigned and do not independently authenticate the publisher.

1. Ask connected users to protect unsent work. Stop the backend and wait for
   it to exit; stopping it can interrupt active sessions.
2. Back up the package directory and any separately configured data,
   frontend, or sounds directories. Keep the backup outside the package
   directory and protect it because it can contain configuration and data.
3. Extract the new archive into a separate empty directory. In the existing
   package directory, replace the backend executable, `web`, `pi`, `sounds`,
   `photon`, `LICENSE`, and `CREDITS.md` with the corresponding files from
   that archive. Do not merge old and new generated directories. Leave
   `config.toml`, `data`, and other user files in place.
4. If `frontend` or `soundsDir` points outside the package, update those
   resources separately as appropriate, without overwriting user files. A
   packaged frontend must match the backend release.
5. Restart the backend with the same options. Connected browser users should
   protect unsent work and reload to use the new frontend. A remote desktop
   client must update its separately bundled desktop frontend independently.

If replacement or startup fails, stop the backend and restore all generated
files from the same backup before restarting. Preserve the current
configuration and data, including any external paths, during recovery.
Browser clients can prompt for a reload when they observe a backend version
change, but cannot detect a same-version replacement or changes before their
first observation. The backend cannot count or save frontend-local drafts.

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

In Settings, **Manage MCP servers** edits Pi's global configuration or a
workspace-trusted project's configuration, even without an open conversation.
Choose the selected session's project or a folder on the backend. Server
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

In Settings, **Manage Pi packages** lists global and trusted-project package
declarations, their sources, and whether Pi finds them on the backend.
Install or remove a whole package in the chosen scope. Pi accepts npm, Git,
and local sources; local paths refer to the backend machine. Packages can
contain executable extensions, skills, prompts, and themes and may require
external tools such as Git or a package manager. Goldfinch does not need a
separate Pi installation.

**Review package updates** shows the global and trusted-project
declarations that Pi can consider before you confirm. Pi's update applies to
both shown scopes, not just the selected scope, and skips local sources and
pinned npm versions. In offline mode (`PI_OFFLINE` set to `1`, `true`, or
`yes`, in any letter case), network installs and updates do not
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

## Providers and settings

Pi is built in, so you don't need to install it. Configure a Pi model before
opening a conversation. By default, Goldfinch uses Pi's shared configuration,
credentials, resources, extensions, trust decisions, and session history under
`~\.pi\agent`. You can select a different backend Pi profile, and
`PI_CODING_AGENT_DIR` overrides that selection. Changes to a shared profile can
affect both Goldfinch and Pi CLI.

By default the agent runs commands with Bash, which Windows does not include.
Install [Git for Windows](https://git-scm.com/download/win) to provide it. To
use PowerShell instead, choose **Edit Pi settings** in Settings, enter `-bash`
and `+powershell` on separate lines under **Default tools**, and restart
Goldfinch. This setting also changes Pi CLI. Your own `!` and `!!` commands
still need Bash. Some tools or extensions may require other system tools.

### Provider management and sign-in

Use **Tools**, then **Provider management**, or **Add provider** in Settings
to manage supported API keys and account logins without an open conversation.
The manager lists configured providers, with **Manage** for each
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
If the provider supplies a link with the code already filled in, **Open
provider page** uses that link; check that the page shows the same code. To
sign in from another device, use **Copy sign-in URL**.
After a credential change Goldfinch refreshes the provider catalog and retained
sessions; the provider catalog refresh may use the network. A request already
in progress continues with its original settings.

### Subscriptions

To use a plan you already pay for, choose **Add provider**, select the
provider and choose its account sign-in button. Then pick one of its models.
The provider sets the plan's limits and terms.

For ChatGPT, select **OpenAI** or **OpenAI Codex**. Usage counts against your
plan's limits.

For GitHub Copilot, select **GitHub Copilot**. Goldfinch shows a code to enter
on GitHub, and the available models follow what your Copilot plan includes.

For Claude, **Anthropic** offers a Claude Pro/Max account sign-in, but that
usage is billed per token as extra usage, not taken from your plan limits. The
Pi team also publishes an experimental extension,
[pi-claude-code](https://github.com/earendil-works/pi-claude-code), which sends
requests through the Claude Code command-line tool so that they count against
your plan. Read its
[billing warning](https://github.com/earendil-works/pi-claude-code#readme)
first, because Anthropic may change how this usage is billed.

To set it up:

1. Install Claude Code and sign in with `claude auth login`.
2. Install Git and Node.js with npm, if you don't have them.
3. In Settings, choose **Manage Pi packages**. Enter
   `https://github.com/earendil-works/pi-claude-code` as **Package source** and
   choose **Install package**. Use the full address.
4. Start a new conversation and pick a model from **Claude Code Subscription
   (Experimental)**.

Pi also supports other plans, such as OpenCode Go, Google AI Ultra, SuperGrok,
Kimi Code and the Z.AI GLM Coding Plan. Some use an account sign-in and others
an API key. See Pi's
[subscriptions list](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/subscriptions.md).

### OpenRouter, OpenCode and other providers

These providers are built in, and most need no server address. Choose **Add
provider**, select the provider, choose a sign-in button and then pick one of
its models.

- **OpenRouter** gives you models from many companies through one account. Sign
  in with your account or an API key.
- **OpenCode Zen** is billed per use, and **OpenCode Go** is a subscription
  plan. Both take an API key from [opencode.ai](https://opencode.ai). This uses
  OpenCode's model service, not the OpenCode agent.

Other common providers:

- **Model makers:** OpenAI, Anthropic, Google, xAI, DeepSeek, Mistral, Meta,
  Moonshot AI and Kimi For Coding, MiniMax, Z.AI and Xiaomi.
- **Hosting services:** Groq, Cerebras, Together, Fireworks, Baseten, NVIDIA and
  Hugging Face.
- **Gateways:** Vercel AI Gateway and Cloudflare AI Gateway.
- **Cloud platforms:** Amazon Bedrock, Azure and Google Vertex. These use your
  cloud account's credentials.

Azure also needs your resource address or name. Signing in asks only for the
key, so set the `AZURE_OPENAI_BASE_URL` or `AZURE_OPENAI_RESOURCE_NAME`
environment variable before you start Goldfinch. See Pi's
[Azure notes](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/providers.md#azure-openai).

Your version of Goldfinch may offer more than these. The provider list in **Add
provider** is the full one.

### Provider catalogs

By default, each newly opened conversation refreshes its Pi provider catalogs in
the background. Turn off **Automatically refresh provider catalogs** in Providers
settings to cancel ongoing automatic refreshes and disable new ones; turning it
back on affects subsequently opened conversations. Setting `PI_OFFLINE`, even
to an empty value, also disables automatic network refresh. Cancellation is
cooperative and cannot recall requests already sent; credential maintenance
that has begun may still finish. An automatic refresh that takes longer than
15 seconds is canceled. Timeouts and failures are reported without blocking an
otherwise usable conversation.
Pi's catalog defaults to `https://pi.dev` and receives requested provider and
model types and the Pi user agent. OpenRouter personalization may send its
configured key to its configured endpoint. Refresh may persist catalog
metadata and trigger credential maintenance. The switch does not disable
sign-in, explicit refresh, or the [llama.cpp startup lookup](#llamacpp-models).

If a conversation fails to start because no model is available, open provider
setup or llama.cpp model recovery from its recovery controls. After configuring
a provider or loading a model, choose **Retry opening conversation**. The
draft stays in place and is not sent automatically. Loading a model does not
change Pi's model scope or guarantee that the conversation can start.

### Custom providers and models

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

### Ollama, LM Studio and other servers

To use a model server that you run, choose **Add provider**, then **Add
independent provider**. Enter a provider ID, the server's base URL, its API
type and an API key. Some keyless servers accept any placeholder as the key.
Then add your models, or discover them from the saved server. Model IDs must
match the ones your server uses.

Ollama usually uses the base URL `http://localhost:11434/v1` with the API type
**OpenAI completions compatible**. For a server on another computer, replace
`localhost` with its name or address. Plain `http` is not encrypted, so use it
only on a network you trust, or use `https`.

As an example, this is a setup for a Strata server on another computer.

Provider:

- Provider ID: `strata`
- Display name: `Strata`
- Base URL: `http://your-server:8080/v1`
- API type: **OpenAI completions compatible**
- API key: `any-placeholder`

Model:

- Model ID: `your-model-id`
- Display name: `My local model`
- Supports reasoning: **Yes**, if your model does

### Default model

In Settings, **Edit default model** sets or clears Pi's default provider and
model globally or for the selected session's project or a chosen folder.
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

### Pi settings

The **Backend Pi profile** selects the shared Pi profile, a Goldfinch-managed
profile, or an existing absolute directory on the backend machine. A saved
choice takes effect when the backend restarts, for all chats and workspace
sessions. `PI_CODING_AGENT_DIR`, when set, overrides the saved choice.
The managed profile lives in `pi-profile` under the backend data directory;
changing or deleting that data directory affects the profile stored there.
Goldfinch does not copy credentials, settings, packages, or sessions between
profiles. Sign-in and trust can differ. Separately configured session roots
remain in use and can show sessions from other profiles; the old profile's
default root is not automatically added. A profile is not an isolation boundary.

In Settings, **Edit Pi settings** saves or clears individual Pi settings
globally, for the selected session's project, or for a chosen project
folder. It includes compaction and per-model limits, queue batching, transport,
images, thinking defaults and budgets, retries and timeouts, tools, shell,
codemode, branch summaries, and extension, skill and prompt paths. Enter
per-model keys as exact `provider/model` IDs. The dialog shows the saved and
effective values, their source, and trust where known. Global settings are
shared with applications using the selected Pi profile; project settings require trust.
Global resource paths are relative to the Pi agent directory, and project
paths to the project's `.pi` directory. Pi combines those paths with package
resources and their inclusion and exclusion rules. Cache warming is
global-only and can generate paid requests, including between runs in idle
mode. Provider retries may delay Pi's handling of usage-limit errors.

The dialog reports separately whether a setting was saved and applied. It can
apply queue batching and image blocking to the selected idle conversation;
other changes, or changes made while it is busy, require reopening it. Project
settings are not applied to a conversation whose workspace is untrusted.
Other open conversations are not changed and extensions are not automatically
reloaded. Clearing a setting restores its Pi inheritance or built-in behavior.
External changes, write failures, and uncertain outcomes leave the draft
available for review.

### System prompts

In Settings, **Edit system prompts** edits the selected Pi profile's `SYSTEM.md` (custom
replacement) and `APPEND_SYSTEM.md` (additional instructions) globally or
for the selected session's project. A workspace-trusted project file takes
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

Pi extensions that prune conversation history should use the `context` hook.
Extensions using `context_with_system` must keep a leading system message or
fold the removed prefix with Pi's `getCurrentSystemMessage()` helper. Goldfinch
rejects a request if extension processing leaves it without a leading system
message rather than guessing which instructions and tool declarations to restore.

Saving does not change project trust or automatically reload conversations.
Reload an open conversation to apply prompt changes, and reopen it after a
trust change. If the file changes externally or a write fails, Goldfinch
retains the unsaved draft for review.

## llama.cpp models

Goldfinch does not run llama.cpp itself. Start a llama.cpp server in router
mode, for example `llama serve` without a model. Then choose **Add provider**,
select **llama.cpp** and choose **Sign in with API key (llama.cpp server)**.
Enter the server URL, which defaults to `http://127.0.0.1:9931`. The API key is
optional.

If a selected llama.cpp model is missing, startup refreshes its configured
router's catalog, unless Pi is offline (`PI_OFFLINE` set to `1`, `true`, or
`yes`). From conversation recovery or the
llama.cpp provider in Provider management, choose **Manage llama.cpp models**
to check the configured router and explicitly load or unload a model.
Unloading requires confirmation and may interrupt conversations using that
model. When other models are loaded, choose **Unload all and load**, **Keep
loaded and load**, or **Cancel**. If replacement loading fails or is canceled,
Goldfinch can offer to restore the previously loaded models; restoration
happens only when confirmed and reports individual outcomes. Loading and
restoration have no time limit; select **Cancel** to stop waiting.

The manager can search Hugging Face, inspect a selected model and its available
quantizations, and start a download. Search and download require explicit
actions. Search uses credentials on the backend; gated models also require
approval and credentials available to the llama.cpp router. Progress and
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
may affect other loaded models. Closing the model dialog does not stop a
router operation. Quitting may end observation without stopping the router; if
the outcome is unknown, check the model list after restarting before retrying.
An unloaded model may disappear from Pi's catalog until it is loaded again.

## Conversations and sessions

This guide uses **session** for durable Pi identity and history, and
**conversation** for the live runtime associated with an open session. A
frontend's selected session and its local draft are client-side state; another
frontend can select another session or observe the same conversation. See the
[domain glossary](../GLOSSARY.md) for the complete terminology.

The **Sessions** region contains the session actions and visible tree. The
separate **Conversation** region contains the selected session's transcript
and message editor. Other sessions can continue working in the background.
The application navigation list contains Notifications, Menu, and Sessions.
Expand Menu to access the main menu bar. Alt+F9 focuses the Menu button, and
Alt+; focuses the active conversation tab.

### New sessions and workspace trust

New sessions use `PI_CODING_AGENT_SESSION_DIR` when set, then Pi's project or
global `sessionDir` setting, then Pi's default directory. Relative paths are
resolved from the selected project. Like Pi CLI, Goldfinch uses the project
setting before asking whether to trust project resources. Session directories
are created as needed when history is persisted. Existing history files are
not moved. Clear, fork, clone, and same-project imports use the open session's
configured directory or its working directory's Pi default; cross-project
imports use the imported project's default directory.

Choose a working directory when prompted. It does not need to be a Git
repository. For protected Pi resources, saved directory or ancestor decisions
take precedence; otherwise Pi's global `defaultProjectTrust` applies. Its
default, `ask`, offers saved directory decisions, session-only decisions, or
trust for the parent and its descendants. Saved decisions are shared with Pi.
`always` permits protected resources without asking; `never` denies them.
A denial skips protected resources. Goldfinch does not apply `project_trust`
extension handlers. Workspace trust is not a sandbox: tools and extensions
can act on the working directory.
`/trust` shows the saved and active decisions and can save a decision for
the current directory. Reopen affected sessions for changes to take effect.

On Windows, Goldfinch recognizes equivalent short and long paths for existing
directories. Pi CLI performs its own trust lookups and may not recognize a
decision saved under another spelling. If Goldfinch reports conflicting
decisions, stop Goldfinch and Pi CLI, back up the trust file named in the
error, and reconcile the entries for that directory to the intended decision
without changing unrelated entries. Reopen the applications afterward.

Use the **Session** menu or session actions for **New workspace session** and
**New chat**. Ctrl+N (Alt+N in a browser) opens the working-directory choice,
prefilled with the current directory when available. Browse for a local folder
or enter a path on the selected remote backend, then choose Start. A
directory's session-tree menu also offers New session here. These actions
create a separate session and do not change the existing session's working
directory.

**New chat** starts without choosing a folder. Each chat uses its own
Goldfinch-managed scratch working directory on the backend. Pi's tools, shell,
global settings, skills, and configured extensions remain available; the
scratch directory is not a sandbox. Normal Pi resource discovery applies,
including instruction files in ancestor directories. Chats use a general-purpose
default system prompt unless a custom Pi prompt is configured. Chats with saved
history appear in Sessions; an untouched chat may not have a history file.
If a saved chat's scratch directory is missing, restore it before reopening the
chat. A fresh chat has its own directory, while clones and forks share the
source chat's files. Deleting a session does not delete its working directory
or scratch files.

### The session tree

The Sessions region starts collapsed. Select **Sessions** to show or hide the
tree; collapsing it retains the current search and tree state.
The Sessions tree groups discovered Pi sessions by working directory.
Use arrow keys to browse and Enter to open a session. Search filters the
tree by directory, session name, first-message preview, or path immediately and
announces the result after 500 milliseconds without typing. First-message
previews are limited to 32 KiB of serialized text; search does not include
text beyond that preview. Goldfinch checks
the default and environment-selected Pi stores and project settings for known
working directories. In Settings, under **Session storage**, choose additional
folders or enter absolute paths, one per line, then select Save session
storage. Goldfinch checks each folder and its immediate subfolders, so you can
add a previous profile's `sessions` folder. The list also lets you remove
folders; removal does not delete their sessions. Historical
Pi `--session-dir` locations are not discoverable unless they are otherwise
known or added here. Discovery errors are listed on the page.

Use the session context menu to rename, delete, pin, unpin, or reorder pins.
To open it, focus a session or directory in the tree and press Shift+F10 or
the Applications key, or right-click it.
With the menu open, P pins or unpins, U moves a pin up, N moves it down, R
renames, H opens session history, and D deletes, when the action is available.
T opens a session in a new tab. In a directory's menu, N starts a new session there and P pins or unpins the
directory. Each menu item shows its letter in parentheses.
Directory pins show their sessions in Pinned without assigning individual
shortcut slots. Only a session with a saved Pi message can be individually
pinned. Individual pin order determines the first ten numbered slots.
Recent groups contain up to ten visited sessions per directory; activity
groups use Pi message dates and do not determine recent shortcut order.
The All group nests sessions under their Pi parent when available; each row
shows its message count and last activity. Show session paths reveals full
paths in every group to distinguish otherwise identical sessions. A filtered
or unavailable parent leaves its matching children at the top level.

### Conversation tabs

New chats and workspace sessions open in a new in-app tab. Opening a session from the tree replaces
the current tab, unless that session is already open. Use **Open in new tab**
in its context menu to keep the current tab. In the tab list, arrow keys move
focus; Enter or Space selects the focused tab. Use **Close current tab** in the
Session menu, or press Delete on a focused tab. A tab's context menu also offers
**Close tab**; open it with Shift+F10, the Applications key, or right-click.
Closing a tab does not delete the session, stop its work, or discard its draft.
Closing the active tab focuses its neighbor.

Tabs are not restored across reloads, restarts, or backend changes. Goldfinch
may restore the selected conversation as one fresh tab. A temporary disconnect
does not clear open tabs.

### Keyboard shortcuts

Open the Keyboard shortcuts dialog from the Help menu or with Ctrl+/, including
while editing text. The main shortcuts are:

- Alt+Shift+N opens or closes Notifications; Alt+Shift+O opens Connections.
- Ctrl+, opens Settings; Ctrl+K expands Sessions and focuses its search field.
- Alt+' expands the session tree and switches between it and the last focused
  conversation control or message heading.
- Alt+F9 moves to the Menu button. Expand it, then use the arrow keys to
  navigate the menu bar and the letters shown in parentheses to activate items.
- Alt+; focuses the active conversation tab.
- Ctrl+1 through Ctrl+0 select the first ten conversation tabs. Browsers may
  intercept these shortcuts for browser tabs or zoom.
- Ctrl+Shift+1 through Ctrl+Shift+0 open individually pinned sessions.
- Alt+Shift+1 through Alt+Shift+0 open recent sessions in visit order,
  excluding the current session.
- Ctrl+N in the desktop app, or Alt+N in a browser, chooses a working directory
  for a new session. Browsers keep Ctrl+N for a new window.
- Alt+B chooses the applicable file or folder, Alt+S starts the applicable
  action, and Alt+C cancels the applicable action in the active dialog or
  focused action section. Otherwise Alt+C moves to the message editor.
- Press Enter in a single-line folder, file, package, provider, model, setting,
  connection, port, or MCP tool field to press its button. Enter does not enable
  network access.
- Ctrl+P pins or unpins the focused directory or session.
- Delete deletes the focused session; F2 or Ctrl+Shift+U renames it.
- Ctrl+Q sends a follow-up; Alt+Q recalls queued messages to the draft.
- Shift+Escape stops the active response.
- Alt+R opens the latest reasoning in the latest assistant message.
- Ctrl+U attaches files; Alt+Shift+Up or `/tree` opens session history.
- Alt+Up in the editor selects the latest user message on the current branch;
  see [Editing the latest message](#editing-the-latest-message).
- Alt+A moves to the latest assistant response; Alt+U moves to the latest user message.
- Alt+[ and Alt+] move between assistant responses, loading an adjacent page at
  the page boundary. If that page contains no responses, repeat the shortcut to
  continue. **Copy response text** copies the response text without reasoning,
  tool activity, or recorded questions, and is unavailable when there is no
  response text. The assistant message also has a whole-message copy action.
- Alt+Shift+C copies only the latest message's text.
- In the transcript, Alt+Page Up and Alt+Page Down move between message pages.
- Alt+/ answers pending questions, and Alt+Enter toggles and saves the editor's
  send-key mode.
- Alt+1 through Alt+0 preview the ten most recent messages, newest first.
  Press the same shortcut twice within the **Double-press interval
  (milliseconds)**, set in Settings under Reading and navigation, to focus that
  message. Spoken previews identify headings, list items, links, and code
  without reading ordinary formatting markers or link destinations. The preview
  limit applies to this spoken content; code punctuation remains available
  to the screen reader.
- In the desktop app, Alt+Ctrl+X quits Goldfinch from its foreground main
  window, with the same checks and warnings as **Quit Goldfinch** in the tray.
- Alt+Shift+G shows the running desktop from another application, including
  when its window is hidden in the tray. If another application already uses
  it, Goldfinch shows a warning instead.
- In the desktop app, Alt+Shift+Delete opens the WebView2 browser task manager.
- F4 announces session activity and queues; Shift+F4 announces model, thinking,
  and context usage. F9 repeats the latest foreground announcement or
  notification. Press the same shortcut twice within one second to read its
  details in a dialog. While a dialog or menu is open, F9 still repeats but does
  not open details, and F4 and Shift+F4 ask you to close it first.
- In the desktop app, Alt+Ctrl+F9 requests a desktop-wide repeat. If the
  frontend cannot confirm the latest announcement, Goldfinch reports
  uncertainty instead of repeating potentially stale text. It does not repeat
  announcements on the startup screen.
- Error Toasts use assertive announcements. While a Toast is showing, press F6
  to focus toast messages; Shift+Tab returns to the previous control.
- Ctrl+L opens model selection; Alt+T cycles the available thinking levels.

When a message or numbered session shortcut cannot run, Goldfinch says why: a
dialog is open, a menu is open, or no conversation is open. Message shortcuts
stay silent in other text fields. Outside dialogs and menus, F4 and F9 also do
nothing while a drop-down list, or a text field other than the message editor,
has focus.

### Reading and navigation settings

In Settings under Reading and navigation:

- **Use relative time (otherwise local time)** sets how message and label times
  read. With relative time, **Also announce local time** adds the local time,
  and **Exclude local time for recent messages** leaves it out for messages
  newer than the **Recent message interval (hours)**.
- **Message preview** selects **Limited preview** or **Full message**. A limited
  preview stops at the **Preview limit (words)**, and **Announce total word
  count** adds the length of the whole message.
- **Transcript load size (messages)** sets how many messages load at a time.
- **Markdown heading levels** selects **Below the message heading** or **Keep
  authored levels**.
- **Follow Pi's configured reasoning visibility** is described under
  [Activity and reasoning](#activity-and-reasoning).
- **Double-press interval (milliseconds)** sets how quickly a message shortcut
  must be pressed twice to focus the message.

By default, times are relative, previews stop at 50 words and announce the word
count, 50 messages load at a time, headings sit below the message heading, and
the double-press interval is 500 milliseconds.

### Announcements

Use Tools to mute sounds or automatic progress speech for the current run.
Alt+Shift+M toggles sound mute, and Alt+Ctrl+M toggles progress speech mute.
Settings under Speech and sound set the defaults. When muted, a sound or
screen-reader announcement already in progress may finish; explicit status
requests remain available.

While a response is active, Goldfinch announces its status periodically, using
varied progress messages. When it has seen the response start, one message per
full minute reports the elapsed time. In Settings under Speech and sound, turn
off **Periodic status announcements** to stop this, or change **Periodic status
interval (seconds)**. It is on by default, every 5 seconds. With an interval of
a minute or more, each announcement gives the elapsed time followed by a
progress message. "Waiting for input." is not repeated while focus is in the
input dialog, or in the only pending question.

**Working message style** picks the personality of these messages: Finch,
Energetic, Witty, Calm, Space, Kitchen, Detective, Romantic, Mischievous or
Plain, with 50 messages each. The default, **Mixed (all styles)**, draws from all
of them.

In Settings under Speech and sound, **Sound and speech order** selects **Sound
first** or **Simultaneous**. The default is **Sound first**.

When `ariaNotify` is unavailable, Goldfinch uses a live region for foreground
announcements and repeats. Local desktop conversation feedback can still use
native speech. Native speech also asks the screen reader for braille output when
the reader supports it.

If desktop feedback disconnects, use the **Reconnect desktop feedback** button
at the bottom of the main window. Reconnecting does not repeat feedback that
may already have been announced; F9 repeats the latest recorded announcement.

### Switching and deleting sessions

Switch sessions while responses continue in the background. An input dialog
offers Handle later, and Escape does the same; the request stays deferred, even
after you switch sessions, its unfinished answer stays in memory while the
request is pending, and Answer pending input reopens it. To cancel the request,
use the Cancel button; it asks first if you have an unfinished answer.
Background input is marked in the tree and becomes available when its session
is selected. Open conversations remain in memory until Goldfinch exits or
releases them for deletion or after `/fresh`, and are reused on revisit.
Detected external changes are reported; a restart may be needed before
reopening a retained session safely.

The desktop and browser interface does not offer session deletion while
connected to a remote backend. This is a client limitation, not an access
control: the backend API can delete sessions for a reachable client with a
controller lease. Protect the backend connection accordingly.

Deletion requires confirmation and defaults to the Recycle Bin. If Windows
cannot recycle a file, it may ask separately for confirmation of permanent
deletion; cancel preserves the file. Deletion stops the session's observed
work and waits for extension shutdown handlers. Other frontends' local drafts
are not deleted with the session and can be reviewed if the session becomes
unavailable. If Windows cancels after the session stops, reopen it to
continue; stopped work does not resume. If a session has no history file,
confirmation closes it and discards this frontend's local draft and attachments
instead.

If deletion succeeds but cleanup fails, use Retry cleanup in the deletion
dialog; this does not delete the session again. After closing the dialog or
reloading the frontend, use **Review session deletion cleanup** to check and,
if needed, retry cleanup against the same running backend. A stale or
unavailable recovery record does not confirm that cleanup finished. Deletion
cannot start if its recovery record cannot be saved. Use **Review saved local
drafts** to find locally saved text for a missing session and copy it
manually. Attachments are not restored after a restart.

If extension shutdown remains pending, dismiss the dialog to keep the file
without deleting it later. The session remains protected until shutdown
settles; other sessions remain usable. A retry requires fresh confirmation.
Independently started extension work may continue after deletion and can
perform actions or recreate the file; recycling cannot undo those actions.
Quit normally waits for a pending deletion decision and operation. After a
pending shutdown is dismissed, Quit warns before attempting shutdown; if it
does not finish, force quit requires separate confirmation.

### Sending messages

Type in Message and select Send, or press Enter. Shift+Enter inserts a newline.
In Settings under Composer, use **Send shortcut** and **Save composer** to
switch to Ctrl+Enter for sending. **Default send while busy** chooses **Steer**
or **Follow-up** for Send and the configured send key while a response is
active; the default is **Steer**. Explicit Steer and Follow-up actions remain
available while busy.
Ctrl+Q sends an explicit follow-up, and idle sends are normal. If a browser
keeps Ctrl+Q for itself, use the Follow-up button. Additional sends
are unavailable during startup or prompt preflight, and while input is pending.
Messages sent during compaction are queued for delivery afterward. Pi extension commands
may run immediately instead of being queued. Pending queues are shown in the
conversation; once delivered, queued text appears as a user message followed
by the response. Alt+Q recalls pending text without stopping; Stop or
Shift+Escape also recalls queued text after cancellation settles, ahead of the
current draft of the frontend that initiated Stop or Recall, even when another
frontend sent the queued text. Other viewers see the shared queue change.
Recall does not restore images, and an unresponsive submission can delay Stop
recovery. Stopping compaction can start delivery of its queued messages.
If delivering a queued message fails after compaction, Goldfinch holds the
remaining ones. During a later compaction it refuses new messages, leaving
your text in the editor, until you recall the held ones with Alt+Q.
Code blocks and whole messages have separate copy actions. An extension can
delay Stop indefinitely or perform independent actions Goldfinch cannot cancel.

### Questions from Pi

When Pi asks a question, use Answer question or Alt+/ to open it. In Settings
under Composer, set **Question presentation** to **Dialog** or
**Inline in conversation**; **Dialog** is the default. Submit the form
directly or review it first. You can skip optional fields, decline or cancel
the whole question, or handle it later. Custom answers are available unless a
field requires a listed or typed value. Multi-select fields can include an
additional custom answer. Some fields allow comments or show recommendations.
Defaults are submitted only when you submit the form.

Questions and individual fields may include extra Markdown context. Use the
**Question context** or **Context for ...** disclosure to expand or collapse
it with the keyboard. Context starts expanded; in Settings under Composer,
change **Question context default** to **Collapsed** if preferred. The saved
default is shared by clients connected to the same backend. Changing one
disclosure does not change that default.

Either frontend viewing the session can answer a pending question; only the
first accepted answer takes effect. Pending questions and unfinished question
drafts are not restored after quitting or a crash. Goldfinch warns before
quitting with pending questions. Waiting announcements pause while you use the
matching question, unless another input is also waiting, and resume when you
leave it unanswered.

Accepted forms and answers, including their context, are saved as unencrypted
JSON in the backend data directory before Goldfinch confirms them. Context
may also appear in session history. Avoid including unnecessary sensitive
details or secrets in questions or answers. Goldfinch checks for saved answers
on connection and when new answers are saved. Use **Review saved answers** in
the conversation to review, copy, or dismiss them, including answers for
sessions that are unavailable.
An answer may already have reached its session; saving
it does not resume an interrupted Pi call. Dismissing an answer may remove
the only saved copy if it has not been recorded in session history. Protect
the backend data directory and session history.
If loading fails or an answer cannot be read, use **Check saved answers** to
retry. Previously loaded answers remain available if a refresh fails.

An agent can request a pending question from another retained session. Before
the question is shared, Goldfinch asks you to approve that relay and shows both
sessions and the question. You can answer the original question directly. If
the receiving agent proposes an answer, Goldfinch asks you to authorize that
exact answer separately. Either approval applies only to the displayed
question and sessions; it does not authorize other actions. Relay approvals
are not a replacement for restricting access to the backend.

Timed extension dialogs show the remaining time by default. In Settings under
Speech and sound, turn the countdown off or change the warning times; the
default warnings are 60 and 10 seconds, and an empty list disables warnings.
Warnings already passed before a dialog is shown are not announced. Warnings
continue while a request in the current session is deferred.
Goldfinch's native question form does not have an automatic timeout.

Goldfinch registers its native `ask_user` tool through Pi's SDK, which gives it
precedence over an extension tool with the same name. Uninstall a conflicting
extension to avoid the collision. Goldfinch requests preferred strict schema
sampling; Pi can use its non-strict path when strict sampling is unsupported.
For supported Google models, Pi's validated tool-calling mode can apply to all
tools in the request. Provider and model support can vary.

Goldfinch also supplies Pi with decision-gating guidance and a bundled skill
for material decisions and missing authorization. This is guidance, not
runtime enforcement; an extension that rewrites the raw provider request can
replace it. Declining or cancelling a question does not by itself stop the
turn or authorize an action.

### Slash commands

#### App commands

Composer commands `/settings`, `/hotkeys`, `/login`, `/logout` and `/debug`
open the corresponding desktop settings, shortcut help, provider management or
logging settings. `/new` opens the new-session dialog; `/new <name>` starts a
named session in the current directory. `/resume` opens session search. `/name`
and `/rename` open the current session's rename dialog; with a name argument,
they rename it directly. These commands do not send a message or remove
attachments.
`/login` and `/logout` both open provider management, where the provider and action
are selected. `/login <provider>` selects a matching provider by ID or name;
choose a sign-in method in the dialog. In the desktop app, `/quit` starts the
normal quit flow, including its warnings.
`/copy` copies the last assistant response text.
`/model` opens the session model picker. `/model <provider>/<model-id>` selects
an exact match in the active scope, or opens a filtered picker when there is no
exact match. An unambiguous model ID can also select directly.
`/thinking` opens the thinking control; `/thinking <level>` selects an available
level, case-insensitively. An invalid level leaves the command in the draft and
reports available levels.
`/delete` opens the confirmation to delete only the current session. The
desktop and browser interface does not offer deletion on a remote backend.

#### Session commands

`/session` shows message and usage statistics across the whole session file,
including branches. It includes prompt-cache activity, cache-warming status,
model and tool/summary usage, and estimated cache re-billing when applicable.
Costs are estimates, not provider bills; unavailable pricing is identified.
`/scoped-models` chooses the models available for session cycling and scoped
search. Changes can apply only to this session or be saved to Pi's shared
settings for future sessions; project settings can override the saved scope.
`/changelog` displays the bundled Pi release notes, selectable by release.
`/export` saves the current branch as HTML or Pi JSONL. Choose a format and
destination, or supply an `.html` or `.jsonl` path after the command. Replacing
an existing file requires confirmation. Canceled or failed exports keep the
command and attachments.
`/import` opens a Pi JSONL file after confirmation; supply a path or choose a
file. A successful import clears the command and keeps the attachments with
the original session. A canceled or failed import keeps the composer text and
attachments. An imported session keeps
its Pi ID; an ID already open under a different file is reported as a conflict.
Cross-project imports are copied into the imported project's Pi session
directory, unlike Pi's current behavior; same-project imports use the current
session directory.
`/fork` creates a session before a chosen user message and restores its text
to the initiating frontend's destination draft; historical attachments must
be added again. The message list shows the newest first; its search field
narrows the list and shows the best matches first. `/clone` copies the
current branch.
Both wait for active and queued source work to settle. `/fresh` starts an empty
session with the current model and thinking level; `/fresh <name>` names it.
After the new session opens, Goldfinch closes the old runtime without deleting
its history. It stays open if another frontend is viewing it or if work becomes
active or queued. Resolve queued or recalled messages before using `/fresh`.
These commands leave drafts and attachments with their source.
If you change sessions or edit the draft while creation is pending, the new
session remains available in the background. A model restoration failure is
reported rather than silently choosing a replacement. If a submission is still
in an extension input hook, wait for preflight to settle before using `/fresh`;
an extension question may need an answer or dismissal first.

`/clear` empties the context of the current session, so the next message starts
without the earlier conversation. The session keeps its name, folder, model,
thinking level, draft and attachments. It does not ask for confirmation,
because nothing is deleted: use `/tree` to return to the earlier conversation.
The session file and `/session` statistics still include the earlier messages.
Wait for current work and queued messages to finish before using `/clear`.

#### Handoff

`/hand-off` prepares an unsent, editable prompt in a new session. Choose the
current agent or a fresh model as the writer, add optional instructions, and
choose whether to keep the source model and thinking level or select the
continuation separately. Place `--fresh` or `--live` and optionally `--same`
before the instructions to preselect those choices. The two writer flags
cannot be combined.

Either writer sends conversation content to its model provider. A fresh writer
uses at most 24,000 Unicode characters of current context: user and assistant
text, plus the summaries Pi keeps after compacting older messages or leaving a
branch. It keeps room for those summaries and then takes the most recent text.
It omits images, tool results and private reasoning, and reports when it had to
shorten the content.
The current agent can use tools, and its writing turn and tool activity stay
in the source, including on failure or cancellation. Handoff waits for active
and queued source work. During live writing you can draft, but sending and
queueing are paused until the writer settles. Cancellation is best-effort: a
provider may still be invoked, and hook or tool side effects are not undone.

The generated prompt belongs to the initiating frontend's destination draft.
If you change sessions or edit the source draft while a handoff is pending,
the new session stays in the background. If destination creation or draft
saving fails, use **Review handoff prompt** to edit it or choose a different
continuation and retry without another writer request. The unsaved prompt is
retained only while that frontend remains open and can receive it. While a
handoff is generating or waiting for review, quitting is blocked until it
finishes or you cancel or discard it, and a browser asks before reloading or
leaving. If generation fails or is canceled, your instructions are filled in
the next time you open handoff for that session. If the
frontend disconnects before saving, recovery is not guaranteed; check the
session before retrying rather than automatically repeating the writer.

#### Extensions, compaction and shell commands

Goldfinch runs Pi's applicable before-fork and before-switch hooks but retains
the source session. Unlike Pi's replacement flow, it does not send the source
a shutdown event until that session actually closes. Extensions that require
replacement-time shutdown may not work identically; disable or remove
conflicting extensions yourself.
`/reload` reloads Pi resources and extensions; retry it after the session
finishes any current work. A failure may leave some changes applied. Pi resets a
process-wide legacy provider registry during reload, which can affect
extensions using it in other open sessions.
Extension status text and working messages appear with session status. While
working, F4 and periodic status feedback use the extension's working message.
Text widgets appear above or below the composer for their owning session.
Terminal styling is removed from this text. Terminal-component widgets are
not supported and are reported as such. An extension title appears alongside
the selected session name in the window title; it clears on extension reload.
Extension commands cannot start, fork, switch or navigate sessions, reload
Pi, or shut it down; Goldfinch shows a warning instead.
Extensions can replace or paste into the originating frontend's session draft
when the origin is known. When no origin is identifiable, review and use
**Claim editor update** before applying it to a frontend's draft. A known
unavailable origin is not silently replaced by another frontend. Background
paste uses the last known selection and reports an error if it is unavailable.
Goldfinch announces updates applied to the current session's draft.
If an editor update cannot be claimed, saved, or acknowledged, check the
draft and use Retry editor update in its session. A saved background update in
a never-sent session is included in draft recovery and Quit risk checks.
If startup fails after an extension queues an editor update, open that failed
session and resolve the update before retrying startup.
Reading the editor through `getEditorText` is not supported; it returns empty
text and Goldfinch shows a warning. Resolve pending
extension updates before quitting or deleting a session; writes during final
shutdown are rejected.
`/mcp` shows Pi's non-terminal MCP status; `/mcp login`, `/mcp logout`, and
`/mcp reconnect` use Pi's supported server interactions.
`/compact` accepts optional summary instructions. Stop can cancel it, and
messages submitted while it runs follow the existing compaction queue.
If it fails after the draft changes, the command is kept separately for review;
resolve it before quitting or deleting the session.
Use `! command` to run a shell command in the session directory and include its
result in Pi's model context, or `!! command` to exclude it. Pi extensions can
intercept these commands. Output and final status appear in the transcript.
Shell commands cannot include attachments; remove them before running one.
Stop cancels Pi's shell execution, but an extension's own pending work may not
be cancelable. Failed or canceled commands remain in the draft; check their
output and effects before retrying.

### Model and thinking controls

The model picker and adjacent thinking control apply to the selected session,
without changing Pi's global defaults. The picker starts with Pi's configured
model scope, if present, and can show all configured models grouped by provider.
Model is an editable search field; Thinking is a select-only control. Click
either control or press Down Arrow while it is focused to open its options.
Alt+T cycles the available thinking levels. An already-started request keeps its
prepared settings; subsequent requests normally use the updated settings,
subject to Pi routing and extensions.
Context usage is shown when available. Each assistant response also has a
Usage disclosure for its available request totals and breakdown. Background
completion, input, warnings and errors are announced while Goldfinch is
foregrounded without changing the selected session. Warnings and errors that
arrive while it is in the background are announced when you return to it.
Finished or stopped responses omit the session name when the selected session
completes while Goldfinch is foregrounded; other-session and background
outcomes include it.

Settings saves and copy actions show brief notifications; copy failures stay
visible beside the affected action. Failed response attempts remain in the
transcript, and the final response outcome is reported when work settles.

### Notifications

The **Notifications** button opens a non-modal panel with pending inputs and
shared history. Open the relevant session to answer a pending input.
Historical input notices are not actionable, and clearing history does not
dismiss a pending input. Pending inputs are not restored after a backend
restart.

The backend persists the latest 200 meaningful notification entries in
`notifications.json` under its data directory. Entries identify backend or
frontend origin and a session when applicable. Clearing an entry or confirming
Clear all affects shared history for every connected frontend. Clear all
removes entries present when it takes effect; later entries are retained.
Text is retained verbatim and may contain sensitive details; everyone who can
reach the backend can read the history.
Goldfinch avoids deliberately storing credentials, prompts, drafts, streamed
responses, and MCP authorization URLs there.

Frontend-origin notifications can wait in a bounded in-memory queue while
disconnected. Closing the frontend before delivery loses that queue; overflow
and delivery failures are reported. A lost acknowledgment leaves the save
uncertain and is not automatically retried. Reopening history or reconnecting
does not replay sounds or speech.

### Drafts and quitting

If a send cannot be confirmed, review the conversation before retrying. While
Goldfinch remains open, select I reviewed the conversation to acknowledge
that review before deleting the session. This does not establish whether the
message was sent; a later successful send or queue recall does not resolve it.

Pi's persisted history remains on the backend in its session directory.
Selections and unsent text drafts are stored on each frontend, including
drafts for conversations that have not yet produced a persisted session.
When automatic restoration is unavailable or a session is missing, use
**Review saved local drafts** to inspect, copy, or delete saved text. Missing
history or uncertain persistence is reported rather than silently replaced.

Closing the window hides it to the tray. Before explicit Quit, Goldfinch checks
that an open editor's latest draft was saved and asks for confirmation when it
observes active work or pending input. If saving the draft fails, Goldfinch
stays open. If the editor does not answer, Quit warns that unsaved drafts and
attachments cannot be checked or saved, and you can cancel or continue. Quit
also warns about connected frontends and when local
never-sent drafts or queued messages could be at risk, and allows cancellation.
Other devices' drafts cannot be inspected by the desktop. A crash or force
quit can still lose unsaved drafts. For a large active-session inventory, the
warning may show only some sessions and reports the total and omitted
queued-message risks.
Before normal exit, Goldfinch waits for Pi credential writes already started
when settlement begins, including writes from a session released for
deletion, and reports errors Pi exposes. Settlement does not prove that every
write succeeded and does not include writes started later. Force quit can
interrupt this wait and is not a clean shutdown.
Force quit also cancels a pending desktop update installation; you can try
installing it again.
If the backend does not answer the Quit check or its cancellation remains
pending, the warning offers either keeping Goldfinch open or force quitting.
If failed backend cleanup does not finish, Quit also offers a separate force
confirmation. Force quitting may lose unsaved data and active work. Pi can
report idle during independently initiated extension preflight or deferred
activity, so Stop or Quit may miss that work. A composer prompt deferred by an
extension's `agent_settled` handler can likewise be missed by Stop or Quit,
later reach a provider despite Stop or during shutdown, or be dropped after an earlier
deferred action fails.

### Suggestions and attachments

The composer offers supported `/` commands, skills and prompt templates, and
`@` file paths at the caret. Choosing a file or folder inserts its path without
the `@`. Enter, Tab or Ctrl+Q accepts a highlighted
suggestion; Escape dismisses it. The Send, Steer and Follow-up buttons use the
text as typed. While extension argument suggestions refresh, selecting a previous
suggestion waits for the updated results and applies it only if still available.
Editing or pressing Escape cancels the waiting selection. When initial argument
suggestions are loading, a previous command suggestion cannot be selected; wait
for the results and select again. Unsupported and unknown commands are reported
without sending them as ordinary messages. If a matching link cannot be inspected,
Goldfinch reports it while retaining other usable path suggestions.

Attach files with the picker or Ctrl+U, or paste supported files and images.
Attachments are kept in memory and listed with their sizes when available.
File messages use paths; images use Pi's image format. Unsent attachments
cannot be restored after restart, and Quit warns before discarding them.
Stop and Alt+Q recall queued text but do not restore queued images.
When Pi's image blocking is enabled, Goldfinch rejects submissions with
attached images and keeps the draft and attachments. Pi replaces images in
tool results with a placeholder before sending them to the model.

### Session history

Open session history from the session menu, with `/tree`, or with
Alt+Shift+Up. Entries that follow one another are listed at one level. A branch
starts with **Other branch:** and sits under the entry that replaced it, which
says how many other branches it has. Search and filters can narrow the tree; a
filtered-out current position is shown separately. The initial filter follows
Pi's `treeFilterMode`; changing it in the dialog does not change the saved
preference.

Choosing an entry uses Pi's navigation and extension hooks. Nothing is deleted.
The dialog then closes and the message editor receives focus. It stays open if
you cancel or the change fails.

Focus an entry and press Shift+F10 or the Applications key to edit or remove its
label, copy its full text, or go to it. With that menu open, E edits the label,
R removes it, C copies the text, and G goes to the entry. Labels require a saved
session and show when they were added. On a history entry, these keys also work:

- Ctrl+C copies the entry's full text.
- Ctrl+Left and Ctrl+Right move to the previous or next entry with other
  branches.
- Ctrl+D shows the default filter and Ctrl+O cycles through the filters.
- Ctrl+T (no tools), Ctrl+U (user messages), Ctrl+L (bookmarked), and Ctrl+A
  (all) switch a filter on or back to the default. Browsers keep Ctrl+T, so it
  works only in the desktop app.

Optional branch summarization may send conversation content to the selected
model provider and can be canceled.

#### Editing the latest message

Alt+Up in the editor selects the latest user message on the current branch; Pi
moves the active context to that message's parent and restores its stored text.
Submitting creates a new branch, without deleting the original entries.
Goldfinch confirms before replacing unsent text or attachments, retains recalled
queue text, and does not restore historical attachments. Selecting the current
leaf is a no-op. On restart Pi uses the last persisted branch, which may differ
from the position shown before Quit or a crash.

In Settings under Composer, **Edit latest message shortcut** can change the key
to Ctrl+Up, which then works only when the editor is empty, so it does not take
over paragraph movement while you type. Your screen reader may use Alt+Up for
its own command; choose Ctrl+Up if it does.

There is no automatic regenerate action: history cannot reliably reconstruct
every original input and attachment. If you navigate and resend manually,
reattach what is needed and expect tools to run again.

### Activity and reasoning

The transcript shows a page of messages at a time. Use **Older messages** and
**Newer messages** to move between pages, or **Latest messages** to return to
live output. A page stays in place when new output arrives. Browser Find and
heading navigation cover the displayed page only. When the latest messages
change while you view an earlier page, **Latest messages** is marked updated.

In the transcript, consecutive reasoning and tool entries within a response
are grouped under **Activity** when there are two or more. Response boundaries,
response text, and recorded questions separate groups; a single entry remains
on its own. Groups start collapsed and
show whether tools are running or have failed. Open a group to access its
individual entries. If another entry arrives while a single entry is open or
focused, the new group stays open.

Reasoning entries start collapsed and can be opened or closed independently.
In Settings under Reading and navigation, **Follow Pi's configured reasoning
visibility** instead follows Pi's explicit `hideThinkingBlock` setting. If Pi
does not specify it, reasoning still starts collapsed. The setting does not
automatically open an existing activity group. Alt+R opens the latest reasoning
in the latest assistant message, opening its activity group if needed.

Very large message text, tool input or output, and shell output appear as plain
text in segments. Use **Previous segment** and **Next segment** to read them.
The content's Copy button copies the complete text, not just the visible
segment; truncated shell output also includes its truncation notice when
copied. The saved history and model context are unchanged. If content grows
while being read, use **Show segments** to display the rest.

## Desktop window and tray

The window close button and Alt+F4 hide the window. Use Alt+Shift+G or the
tray menu to show it, and the tray menu to quit. The shortcut works while
Goldfinch is running; it does not start a quit application. A second launch
in the same Windows session shows the existing instance instead of starting
another backend.

## Portable package

The portable package targets Windows x64 and requires the Microsoft Edge
WebView2 Runtime. The package does not install it. WebView2 is included with
Windows 11 and is often present on Windows 10, but check or install it if
needed from [Microsoft's WebView2 download page](https://developer.microsoft.com/microsoft-edge/webview2/).
The runtime is serviced separately from the portable Goldfinch files.

Releases provide `Goldfinch-win-Portable.zip`, a Velopack portable package
that can update itself. Extract all of it and run its `Goldfinch.exe`. The
application files below are in its `current` directory, and `data` is beside
that directory. A source build produces the same files, without the updater, in
`dist\portable\Goldfinch`. The package does not use a development server or a
Bun executable from PATH. Its main contents are:

```text
Goldfinch.exe       native shell and embedded frontend and startup pages
backend.exe         compiled Bun backend sidecar
app\manifest.json   payload compatibility and version information
app\frontend\       web interface files
app\backend\sounds\ bundled sounds
pi\                 bundled Pi resources and provider
photon\             image-processing WASM
speech\             screen reader and speech library
LICENSE             Goldfinch license
CREDITS.md          Pi and Prism credits
portable            selects adjacent portable data
data\               settings and logs, created on use
```

### Replace an application payload

Quit Goldfinch completely and back up `data` before replacing application
files. Use a complete matching package rather than mixing files from different
builds, and keep the existing `data` directory. Shared Pi configuration,
credentials, and sessions remain in their existing configured locations.
Compatibility checks cannot detect every missing or incompatible file.

### Velopack updates

The Velopack portable package has separate **Check for updates**,
**Download update**, and **Install and restart** actions under **Updates**,
then **Desktop updates**. With the **Updates** menu open, D opens Desktop
updates and, on a remote backend, C opens Connected backend updates. Goldfinch
checks at startup, but downloading and installing require explicit action. An
automatic check that finds an update produces a local notice; an available
update is also indicated on **Updates**.
The dialog shows the selected release notes, when available, and links to the
complete changelog. Opening the dialog does not repeat the check. The desktop
channel can follow the installed version, select stable only, or include
prereleases. Following the installed version includes prereleases until a
stable version is installed. Prerelease eligibility also includes stable
releases. Only newer eligible releases are installed. Desktop and standalone backend
channel choices are independent.

Checks and downloads use GitHub Releases from the public Goldfinch repository
and do not require GitHub CLI or a GitHub account. Velopack's GitHub source
considers only the first ten releases, and GitHub may rate-limit
unauthenticated requests. The regular, non-Velopack portable package does not
support these updates; neither does a debug build. Update those builds by
replacing their application files. Update assets are unsigned, so they do not
provide independent publisher authentication.

Save or discard Settings changes before installing. Installation follows the
normal Quit prompts and checks for other processes using the same package.
If the check or updater launch fails, resolve the reported problem, restart
Goldfinch, and retry. The process check cannot prevent another instance from
starting after the check.

If an update cannot recover, quit Goldfinch and back up the existing package
and its `data` directory. Extract a complete Velopack portable ZIP into a new
directory, copy the backed-up `data` directory beside its `current` directory,
and launch the new `Goldfinch.exe`. Keep the backup until the replacement is
working. Shared Pi configuration, credentials, and sessions remain in their
existing locations.

## Sound themes

Finch is the default bundled sound theme. The theme selector also offers
built-in sounds and named folders in `sounds` under the backend's data
directory. Remote frontends use the selected backend's themes.

In Settings under Speech and sound, each cue has a Preview button. It uses
the currently selected theme, even before saving and even when that cue's
sound is unchecked. A preview plays once, including generation. Activate
its Stop button to end it, or preview another cue to replace it. Closing
Settings stops the preview without affecting normal feedback sounds.

For the standard portable package the sounds directory is `data\sounds` beside
`Goldfinch.exe`.
In a Velopack portable layout, it is `data\sounds` beside `current`, outside
the replaceable application directory. Without a portable marker, it is
`%LOCALAPPDATA%\dev.goldfinch.desktop\sounds`.

Create a folder such as `sounds\My theme` and add any of these files:

```text
submission.wav
thinking.wav
tool-start.wav
tool-finish.wav
tool-interrupted.wav
queue.wav
completion.wav
stop.wav
error.wav
input.wav
generation.wav
```

Use uncompressed PCM WAV files with one or two channels and 8-bit or 16-bit
samples. Restart the backend after changing theme folders or files; for the
Local backend, quit and restart Goldfinch.
Select the theme in Settings under Speech and sound, then save that section.
Tool start and finish sounds are enabled by default; their speech is off.
Interrupted-tool speech and sound have separate settings. When a tool reports
an error without a distinct interruption outcome, Goldfinch cannot tell whether
it failed or was interrupted.
Files you omit use built-in sounds; if the selected folder is missing,
Goldfinch reports it and uses built-in sounds. An invalid or unplayable file
is reported instead of being treated as played. The generation sound repeats while
the selected session generates and pauses when Goldfinch is not foregrounded.
By default, the sound starts every two seconds, or as soon as a longer clip
finishes. Leave the pause field empty for this cadence. To set a fixed pause
after each playback instead, enter 0–20,000 milliseconds; zero loops
continuously. The pause setting appears when generation sound is enabled.
A custom folder with the same name as a bundled theme replaces that theme;
its missing files use built-in sounds, not files from the bundled theme.

## Settings and diagnostics

With the `portable` marker present, Goldfinch stores `settings.toml` and
`logs` in the adjacent `data` directory. In a Velopack portable layout, its
`.portable` marker selects `data` beside `current`, not inside it. Without a
portable marker, the runtime uses the local app-data directory for
`dev.goldfinch.desktop`; this does not provide an installer.

Each run that starts the local backend has a directory under `logs` with
`native.log` and, once backend logging starts, `backend.log`. A desktop run in
Remote mode writes no local log. The application retains the current owned run
and up to nine verified previous owned runs. Runs whose manifests cannot be
verified are preserved separately and reported; they can increase the total.
A run's `run.json` describes its start time, runtime, package versions, and data
directory. Use the Open logs control to find the directory.
Settings, under **Logging and files**, has controls for logging, **Open
logs**, and **Open settings file**. Manual edits to settings take effect after
a full Quit and relaunch, not a tray hide. An externally changed settings file
is reported on save rather than silently overwritten.

Backend diagnostic entries use fixed failure categories and agent or extension
outcomes; debug logging also records selected lifecycle and queue transitions.
Frontend failures include a fixed exception category and, when available, an
app-source or bundle category, raw error message, stack, source, and location.
Packaged desktop builds can also report the original source location for a
bundle error, using a mapping that does not contain source code.
Error details may themselves contain private text, filesystem paths, URLs, or
credentials; entries are subject to log size limits. Inspect logs before sharing
them; Goldfinch does not transmit logs automatically.

**Log full conversation event payloads** is a separate opt-in that requires
debug logging. It records published conversation events in a separate
`payload.log`, which can contain conversation text, tool input and output,
error details, credentials, and paths. On Linux, new payload logs are in a
private `payload-*` subdirectory of the run's log directory; existing logs are
not moved. It does not record every provider
request or response. The log rotates and discards older entries. Disabling
debug logging also disables payload logging; existing logs remain until
removed or rotated out. Review logs before sharing them.

Help > **App Info** (Alt+I) displays application and runtime information.
Its **Copy diagnostics** action copies the displayed report; review it before
sharing. **Open logs** opens the local log directory when available.
The Git revision identifies the source commit when available; it does not
indicate whether the source tree had uncommitted changes.

Startup errors offer relevant recovery actions, including Retry and Quit.
If the interface fails to draw later, Goldfinch shows a message with a
**Reload** button instead of an empty window.
An unexpected backend exit does not automatically restart it. If an external
logs or settings window opens behind Goldfinch, use Alt+Tab to reach it.
Native log initialization errors are reported, but later native log write
failures may not be visible in the interface.
