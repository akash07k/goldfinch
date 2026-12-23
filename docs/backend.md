# Backend integration

The Bun backend for Goldfinch.

Goldfinch pins Pi 1.11.0.

For a standalone backend, repeat `--browser-origin` with each browser
frontend origin allowed to connect across origins, such as
`https://frontend.example`. Origins must not include a path or credentials.
This only configures browser access; it does not authenticate network clients.
Same-origin browser access needs no option when the `Host` header is an IP
address, a single-label name, or a name ending in `.localhost`, `.local`,
`.lan`, `.home.arpa`, `.internal`, or `.ts.net`. For any other host name, or
when a proxy replaces the public `Host` header, explicitly allow the browser
origin.

The prompt guard tracks Pi preflight until settlement and
reapplies cancellation at `agent_start` and `compaction_start`. It depends on
Pi's event ordering and provider abort handling; recheck both on upgrades.
An extension can delay Stop or Quit indefinitely or perform independent work
that the guard cannot cancel. Prompt acknowledgment uses Pi's internal
`preflightResult` callback; its behavior must also be rechecked on upgrades.
If Pi defers a prompt during an extension's `agent_settled` handler, it can
resolve the original prompt early. Stop or Quit may miss that prompt, which
can later reach a provider or be dropped.

Transcript identities depend on Pi's message persistence ordering. Recheck
this behavior on Pi upgrades.
Extension editor updates are queued per retained session until the composer
claims, saves, and acknowledges them. An uncertain claim requires draft review
instead of automatic replay. Graceful Quit and session deletion require
pending updates to be resolved; editor writes during shutdown are rejected.
Response outcomes rely on Pi's assistant-message and `agent_settled` ordering;
recheck failure, retry and cancellation behavior on Pi upgrades.
For shell-only and usage-only file-backed sessions, Goldfinch writes Pi's
entries and sets Pi's internal `flushed` field when needed. This reuses
the guarded shell-persistence approach used by pi-web; recheck the field,
persistence behavior and deferred shell-message ordering on Pi upgrades.

Branch-only HTML export first uses Pi's public JSONL export, then its internal
`exportFromFile` renderer. The compiled backend bundles the renderer and stages
Pi's HTML templates. Recheck the internal API, branch isolation and packaged
resources on Pi upgrades.

Pi reload resets its process-wide legacy compatibility API provider
registry. Extensions using it in other retained sessions may lose their
registrations. Pi's session-local provider runtime is separate. In an
uncompiled Bun backend, reloading an edited extension may reuse its cached
module.

Pi reports invalid `models.json` as a startup warning. Goldfinch instead
rejects invalid model configuration rather than silently ignoring it.

The llama.cpp manager bundles Pi's private llama and Hugging Face
helpers. Recheck their signatures and packaged behavior when upgrading Pi.
The package manager uses Pi's public package manager. Pi can reject an update
while other update tasks are still running, so Goldfinch blocks further package
mutations after that uncertain outcome until backend restart. Check package
processes and files before restarting; restart does not prove they stopped.

Notification history is stored under the backend data root. It contains
verbatim text and is accessible to connected frontends; it is not a private
per-client log. MCP configuration revision checks are not atomic with the
subsequent replacement, so a concurrent external write can still be lost.

History filtering and searchable text mirror Pi's tree selector, which
is terminal-specific. Recheck that behavior when upgrading Pi.

## Pi integration

- Google AI Ultra is exposed by Pi's provider runtime.
- Pi owns the codemode `api()` lookup, tool output schemas, tool exposure,
  prompt sections, and MCP cleanup. Goldfinch delegates those behaviors to Pi;
  its MCP status view only displays names, descriptions, namespaces and exposure.
  Goldfinch's displayed built-in codemode inline budget follows Pi's default of
  zero. Pi's system prompt also reports the current model identity.
- Model catalog responses retain Pi's rank and label. The model picker uses
  Pi's fuzzy matching and rank penalty within each provider; model scope can
  also search labels. Pi's llama.cpp provider supplies its ranked catalog and
  reads `LLAMA_BASE_URL` when no saved endpoint exists. Goldfinch's explicit
  refresh and router operations resolve the same environment-only setup.
- Radius defaults and MCP transport are provided by Pi.
