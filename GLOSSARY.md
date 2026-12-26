# Goldfinch domain glossary

This glossary distinguishes terms used by Goldfinch's user documentation and
product architecture. Unless a later section says otherwise, these definitions
describe the current implementation.

## Actors and runtimes

### Backend

The Bun runtime that owns Pi integration, conversation runtimes, server routes,
settings, storage, and backend data. A backend can be desktop-owned or
standalone.

### Desktop shell

The Tauri and Rust application that owns the Windows window, tray, shortcuts,
local backend lifecycle, native commands, feedback, sounds, and desktop
updates.

### Local backend

The backend process started and supervised by the desktop shell. It stops with
the desktop-owned application lifecycle.

### Standalone backend

A backend that runs independently on Windows or Linux and serves a browser
frontend. Its network listener is not authenticated by Goldfinch.

### Frontend

The React interface running in the desktop WebView or a browser. A frontend
owns its local backend/session selection, draft storage, and presentation
state.

### Pi runtime

The bundled agent harness that performs provider requests, executes tools, and
persists session history. Goldfinch integrates with Pi but does not replace Pi's
runtime, profile, credentials, or trust decisions.

### Provider

A Pi-backed source of models and model requests. A provider may use a hosted
service, a local compatible server, or another supported integration.

### Model

A provider-specific execution target selected for a conversation.

## Sessions and conversations

### Session

A durable Pi history associated with a working directory and, when persisted,
a session file. A session can be discovered, renamed, branched, cloned, forked,
imported, deleted, or opened as a live conversation.

### Conversation runtime

The backend-owned live state associated with an open session. A conversation
runtime includes activity, model selection, transcript entries, queues, pending
input, diagnostics, and response outcomes.

### Conversation view

A frontend's presentation of one conversation runtime. A view includes local
selection, draft, accessibility feedback, and rendering state, but it is not a
separate persisted session.

### Frontend selection

A client-local choice of backend and session. Different frontends can select
different sessions or observe the same conversation.

### Retained conversation

A conversation runtime that remains in backend memory when a frontend selects
another session or backend. The retained session identity remains durable, but
the retained resource is the live runtime.

### Conversation state snapshot

A validated representation of one selected conversation and optional retained
background conversations. It includes runtime status, activity, model state,
queues, pending requests, transcript entries, and diagnostics.

### Conversation event

A transient backend event such as a message update, tool event, feedback event,
or notice. Events update a conversation view and are not themselves persisted
session entries unless Pi records a corresponding history item.

### Session history

A tree of persisted entries for one session. A leaf identifies the active
history position. Navigation, clone, fresh, and fork operations select or
create another history position or session.

### Transcript

The frontend presentation of conversation history, including user messages,
assistant messages, tool activity, extension output, and lifecycle events.

### Draft

Unsent text and attachment selection stored by a frontend for a selected
backend and session identity. Drafts are not synchronized by the backend or
between frontend devices. A frontend can retain a draft before Pi has produced
a persisted session file.

### Message

Application-facing user or assistant content. Transcript and Pi history entries
can also contain non-message records, so `message` is narrower than `entry`.

## Work and interaction

### Prompt

A user submission sent to a conversation, with text and optional attachments.

### Steering

A prompt queued to interrupt or guide work already in progress, subject to
the Pi runtime's supported behavior.

### Follow-up

A prompt queued for a later run after the active work settles.

### Queue

Pending submitted prompts, separated into steering and follow-up behavior.

### Queue recall receipt

A record produced when queued content is captured and removed from Pi's active
queue for return to a frontend composer. A receipt can be clearing, ready, or
uncertain. It then needs a frontend claim or review and acknowledgement before
it no longer constrains destructive or lifecycle operations.

### Recall

An operation that creates or resolves a queue recall receipt. Recall does not
prove that each frontend has restored the returned text.

### Response outcome

The final observed state of an active response: `finished`, `failed`, or
`stopped`. A stopped response does not imply that independent extension work
was cancelled.

### Input request

Pi extension work waiting for a select, confirmation, text input, editor
response, or workspace-trust decision. A response resolves one pending request
for that session; cancellation and timeout resolve it without a submitted
answer.

### Question request

Structured conversation work with one request ID, form, session identity, and
tool-call identity. A question is separate from a generic input request and can
be answered, declined, cancelled, or interrupted.

### Question submission

An idempotent attempt to settle one question request. A submission binds a
`submissionId` to one request, response, and provenance. Its outcome is
`accepted`, `settled`, `interrupted`, or `unknown`.

### Editor action

A queued replace or paste operation that must be claimed by a frontend composer
and acknowledged after the frontend handles it.

### Notification

A backend- or frontend-originated event with a kind, message, optional session
identity, and timestamp. Notification history is shared backend data and is
accessible to connected frontends.

## Trust, storage, and boundaries

### Workspace trust

Pi's decision about loading or using protected project resources for a working
directory. Workspace trust is not backend authentication and is not a sandbox
for tools.

### Backend access

Reachability to a Goldfinch backend. Local bind configuration, network policy,
and HTTPS can constrain access, but Goldfinch does not provide backend user
authentication.

### Browser origin policy

Cross-origin request rules for a browser frontend. An origin allowlist controls
which browser origins may call the backend; it is not client authentication.

### Controller lease

A short-lived, renewable connection identifier that associates requests and
event streams with one frontend-selected view. Any reachable client can acquire
a lease. A lease coordinates connection expiry, pending work, selection, and
event delivery; it does not identify or authenticate a person.

### Platform permission

An operating-system decision that permits an application to reach a resource
such as a local network. Platform permission is separate from backend access,
controller leases, and workspace trust.

### Provider authorization

Credentials or sign-in state used by Pi to access a model provider, MCP server,
or local model service. Provider authorization does not authenticate a client
to the Goldfinch backend.

### Backend data

Goldfinch settings, logs, uploads, and notification history stored under the
backend's data directory.

### Pi profile

Pi's configuration, credentials, extensions, packages, trust decisions, and
session persistence on the backend machine.

### Frontend local storage

Client-local selection, drafts, draft recovery records, and frontend
preferences. A connected backend cannot inspect or count it.

### Connected client

A desktop or browser frontend using a backend over the network or a local
endpoint. Origin allowlists and frontend identifiers do not authenticate a
connected client.

## Invariants

- A session identity, live conversation runtime, frontend selection, and
  frontend draft are distinct.
- A conversation runtime status (`starting`, `ready`, `closed`, or `failed`) is
  distinct from its activity (`waiting`, `working`, `streaming`, `compacting`,
  `stopping`, or `idle`) and from a response outcome (`finished`, `failed`, or
  `stopped`).
- Multiple frontends can observe one conversation, but each frontend owns its
  selection and drafts.
- Backend and Pi persistence are owned by the backend machine; frontend local
  storage is owned by the frontend device.
- Workspace trust is independent from backend network authentication.
- Browser origin policy and controller leases do not authenticate a user.
- Provider or MCP authorization does not grant access to the Goldfinch backend,
  and backend access does not imply Pi workspace trust.
- Each running backend should use its own data directory; Goldfinch does not
  establish exclusive ownership of a selected data directory.
- Stop and Quit depend on work visible to Pi and cooperative extension
  behavior.
- The frontend and backend should come from the same release or source
  revision.

## Open terminology decisions

The documentation sometimes uses `session` for both a durable session and its
live conversation. Proposed usage:

- Use **session** for durable Pi identity, files, discovery, and history.
- Use **conversation runtime** for backend-owned live state and **conversation
  view** for frontend presentation.
- Use **frontend selection** when only a client's current choice is meant.
- Use **workspace trust** instead of generic `trust` for project-resource
  permission.

These terminology proposals are not code rename requirements and do not change
public contracts.
