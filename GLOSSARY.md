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

A backend that runs independently on Windows or Linux and serves browser or
native frontends. Its network listener is not authenticated by Goldfinch.

### Frontend

An interface running in the desktop WebView, a browser, or the native Android
application. A frontend owns its local backend/session selection, draft
storage, and presentation state.

### Android frontend

The native Kotlin and Jetpack Compose client under `apps/android`. It connects
to an existing backend over HTTP or HTTPS, discovers sessions, opens a
conversation, subscribes to backend events, and renders a local conversation
view. It does not run Pi or create a backend of its own. The current manifest
permits cleartext HTTP; encryption still depends on the backend endpoint and
network path.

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

### Session identity

The logical Pi identity associated with a working directory and, when a file
exists, a session file. A session identity can be open before history has been
persisted, so its persistence can be `persisted`, `unpersisted`, or `uncertain`.
A persisted identity can be discovered; an identity can be renamed, branched,
cloned, forked, imported, deleted, or opened as a live conversation.

### Persisted session history

The durable Pi history available through a session file. Persistence is separate
from whether a conversation runtime is currently open.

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

### Conversation target

An Android client request to open a backend working directory and optional
session file or session ID. It identifies what to open, not a user or an
authenticated principal.

### Conversation guard

The Android client's local endpoint and session ID check for action ownership.
The guard rejects an action if the active connection or selected session has
changed. It prevents stale local work from acting on another endpoint or
session; it is not backend authentication and is distinct from the controller
lease.

### Retained conversation

A conversation runtime that remains in backend memory when a frontend selects
another session or backend. The session identity remains distinct, but the
retained resource is the live runtime.

### Conversation state snapshot

A validated representation of an optional selected conversation and any
retained background conversations. It includes runtime status, derived
activity, admission state, model state, queues, pending requests, transcript
entries, and diagnostics.

### Conversation event

A transient backend event such as a message update, tool event, feedback event,
or notice. Events update a conversation view and are not themselves persisted
session entries unless Pi records a corresponding history item.

### Session history tree

A tree of persisted entries for one session. A leaf identifies the active
history position. Navigation, clone, fresh, and fork operations select or
create another history position or session. A session identity without a usable
file has no persisted session history to navigate.

### Transcript

The frontend presentation of conversation history, including user messages,
assistant messages, tool activity, extension output, and lifecycle events.

### Draft

Unsent text and attachment selection stored by a frontend for a selected
backend and session identity. Drafts are not synchronized by the backend or
between frontend devices. A frontend can retain a draft before Pi has produced
a persisted session file. Android stores each draft in application
`SharedPreferences` keyed by endpoint and session ID, together with uncertain
send state and applied recall receipt IDs. The current Android draft persists
text and recovery metadata, not attachments.

### Uncertain send

An Android frontend-local recovery state meaning a prompt request may have
reached the backend before the connection or response failed. The client blocks
another send until the conversation is reviewed and the draft state is
acknowledged.

### Message

Application-facing user or assistant content. Transcript and Pi history entries
can also contain non-message records, so `message` is narrower than `entry`.

## Work and interaction

### Prompt

A user submission offered to a conversation, with text and optional
attachments. Submission is admitted through preflight and can start, be queued,
or fail before reaching the provider.

### Prompt admission

The backend decision that allows a prompt to start or enter a queue. Admission
is represented to frontends as `canSend`, but it is evaluated separately from
runtime status and displayed activity. It considers readiness, preflight,
stopping, navigation, compaction, held queue state, and pending input or
questions.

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
be pending, settling, accepted, or interrupted before its request completes.

### Question submission

An idempotent attempt to settle one question request. A submission binds a
`submissionId` to one request, response, and provenance. Its outcome is
`accepted`, `settled`, `interrupted`, or `unknown`. `accepted` means the backend
accepted one submission for that question, not that an interrupted conversation
will necessarily continue processing it. `settled` means another submission
already won. `unknown` requires retrying the same submission identity to learn
whether it was accepted.

### Request view

Frontend-local state for a pending request or a retained submission result.
Android can keep an attempt after the live request disappears, allowing the
client to review or retry an uncertain outcome without treating the attempt as
the backend's current pending request.

### Android request capability

The Android frontend can answer text/editor input and structured question
requests. It displays other request kinds, including MCP sign-in, select,
confirmation, and workspace trust, as web-frontend work rather than answering
them locally.

### Editor action

A queued replace or paste operation that must be claimed by a frontend composer
and acknowledged after the frontend handles it.

### Notification

A backend- or frontend-originated event with a kind, message, optional session
identity, and timestamp. Notification history is shared backend data and is
accessible to connected frontends.

## Trust, storage, and boundaries

### Workspace trust

The effective policy for loading or using protected project resources in one
working directory. Workspace trust is not backend authentication and is not a
sandbox for tools.

### Saved workspace-trust decision

A trusted or denied decision saved for a directory and inherited by applicable
descendants. A more specific saved decision overrides an inherited one.

### Session trust override

A trust or denial decision that applies only to one open session. It can
override an automatic policy without creating a saved directory decision.

### Active workspace trust

The trust state applied to an open conversation runtime. It is resolved from a
saved decision, a session override, or Pi's default trust policy. Active trust
is fixed in the runtime until it is re-evaluated by reopening or reloading the
conversation.

### Automatic trust policy

Pi's `defaultProjectTrust` behavior when no saved or session decision applies.
`ask` can produce an input request for a project with trust-requiring resources;
`always` and `never` resolve without that prompt.

### Backend access

Reachability to a Goldfinch backend. Local bind configuration and network policy
constrain access, while HTTPS can protect transport, but Goldfinch does not
provide backend user authentication.

### Browser origin policy

Cross-origin request rules for a browser frontend. An origin allowlist controls
which browser origins may call the backend; it is not client authentication.
Native clients such as Android do not have browser-origin identity and are not
protected by this browser policy.

### Controller lease

A short-lived, renewable connection identifier that associates requests and
event streams with one frontend-selected view. A client that passes any
applicable origin policy can acquire a lease. A lease coordinates connection
expiry, pending work, selection, and event delivery; it does not identify or
authenticate a person.

### Platform permission

An operating-system decision that permits an application to reach a resource
such as a local network. Platform permission is separate from backend access,
controller leases, and workspace trust. Android requests
`ACCESS_LOCAL_NETWORK` before connecting to a local backend; that permission
does not authenticate the backend or client.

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
preferences. On Android, selection uses endpoint, working directory, session
file, and session ID; drafts use endpoint and session ID. A connected backend
cannot inspect or count frontend storage.

### Connected client

A desktop, browser, or native Android frontend using a backend over the network
or a local endpoint. Browser-origin policy applies to browser requests.
Origin allowlists, frontend identifiers, controller leases, and Android platform
permissions do not authenticate a connected client.

## Invariants

- A session identity, live conversation runtime, frontend selection, and
  frontend draft are distinct.
- A conversation runtime status (`starting`, `ready`, `closed`, or `failed`)
  is lifecycle state. Activity (`starting`, `closed`, `failed`, `waiting`,
  `working`, `streaming`, `compacting`, `stopping`, or `idle`) is a presentation
  projection and can mirror status. Neither state establishes prompt admission.
- Prompt admission is separate from activity. A runtime can appear idle while
  preflight or another operation makes `canSend` false.
- Multiple frontends can observe one conversation, but each frontend owns its
  selection and drafts.
- Backend and Pi persistence are owned by the backend machine; frontend local
  storage is owned by the frontend device.
- The Android frontend consumes the existing backend conversation contracts;
  it does not define a separate session, transcript, or request persistence
  format.
- Android platform permission permits network reachability only; it grants no
  backend identity, workspace trust, or provider/MCP authorization.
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

- Use **session identity** for logical Pi identity and **persisted session
  history** for durable file-backed history.
- Use **conversation runtime** for backend-owned live state and **conversation
  view** for frontend presentation.
- Use **frontend selection** when only a client's current choice is meant.
- Use **workspace trust** instead of generic `trust` for project-resource
  permission, and name saved, session, active, or automatic scope when it matters.

These terminology proposals are not code rename requirements and do not change
public contracts.
