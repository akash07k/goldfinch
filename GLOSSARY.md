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
owns its local connection selection, draft storage, and presentation state.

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

### Conversation

The live runtime and presentation state associated with an open session. A
conversation includes activity, model selection, transcript entries, queues,
pending input, diagnostics, and response outcomes.

### Frontend selection

A client-local choice of backend and session. Different frontends can select
different sessions or observe the same conversation.

### Retained session

A session whose live conversation runtime remains in backend memory even when
another session or backend is selected in a frontend.

### Session history

A tree of persisted entries for one session. A leaf identifies the active
history position. Navigation, clone, fresh, and fork operations select or
create another history position or session.

### Transcript

The frontend presentation of conversation history, including user messages,
assistant messages, tool activity, extension output, and lifecycle events.

### Draft

Unsent text and attachment selection stored by a frontend for a backend and
conversation. Drafts are not synchronized by the backend or between frontend
devices.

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

### Recall

A request to return queued submitted content to the composer instead of leaving
all of it pending in the conversation queues.

### Response outcome

The final observed state of an active response: `finished`, `failed`, or
`stopped`. A stopped response does not imply that independent extension work
was cancelled.

### Input request

Conversation work waiting for a select, confirmation, text input, editor
response, project trust decision, or structured question answer.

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
- Multiple frontends can observe one conversation, but each frontend owns its
  selection and drafts.
- Backend and Pi persistence are owned by the backend machine; frontend local
  storage is owned by the frontend device.
- Workspace trust is independent from backend network authentication.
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
- Use **conversation** for the live runtime and user-facing transcript.
- Use **frontend selection** when only a client's current choice is meant.
- Use **workspace trust** instead of generic `trust` for project-resource
  permission.

These terminology proposals are not code rename requirements and do not change
public contracts.
