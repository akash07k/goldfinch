# Architecture

Goldfinch combines a Windows desktop shell, a Bun backend, and a React
frontend. Shared contracts define the messages exchanged across these
boundaries.

The [domain glossary](../GLOSSARY.md) distinguishes a durable session from its
live conversation and from a frontend's local selection.

## Components

- `apps/desktop/src-tauri` owns the native window, tray, desktop lifecycle,
  local backend process, platform commands, speech, sounds, and updates.
- `apps/backend` owns Pi integration, HTTP and event routes, session
  runtimes, shared actions, and backend data.
- `apps/web` owns the interface, frontend selection and drafts, settings,
  session navigation, and transcript presentation.
- `packages/contracts` defines shared types and validation.
- `tools/portable` and `tools/standalone` build their respective package
  layouts.

The desktop shell starts and supervises its local backend. The backend keeps
a live Pi runtime for each retained conversation. Frontends connect to a
backend and can select different sessions or observe the same conversation.
The standalone backend runs independently on Windows or Linux and serves the
browser frontend.

## Trust and data

The local desktop listener starts with network access disabled on a fresh
installation. Enabling it exposes an unauthenticated backend. The standalone
backend defaults to all IPv4 interfaces. Neither frontend identifiers nor
browser origin restrictions authenticate clients. Protect network access
before enabling it.

Pi configuration, credentials, trust decisions, and sessions belong to Pi's
shared profile on the backend machine. Goldfinch settings, logs, uploads, and
notification history belong to the backend's data directory. Frontend drafts
are stored separately in the frontend's local storage. Connected frontends
can access shared notification history.

## Integration limits

The bundled Pi version is pinned, and selected provider, persistence, and
export integrations use Pi internals. Stop
and Quit depend on work visible to Pi and cooperative extensions; independent
extension work or deferred prompts may escape observation. Review the
[user guide](user-guide.md) and [backend notes](backend.md)
for operational limits and recovery.
