# Changelog

Notable user-facing changes are recorded here by release. Entries under
Unreleased describe changes that have not yet been published.

## Unreleased

## 0.2.0

### Chats and sessions

- **Chats without a folder:** Start a general-purpose chat without choosing a
  project, or start a workspace session in a specific directory. Chat working
  directories are not a sandbox.
- **Conversation tabs:** Keep several conversations open, switch between them,
  and open sessions in new tabs. Closing a tab does not stop or delete its
  session. Tabs are not restored after a reload or restart.
- **Session navigation:** Use the reorganized menus and session tree to find
  actions, open sessions, and start a workspace session from a directory.
  Configured session-storage folders are searched along with their immediate
  subfolders.

### Reading conversations

- **Message pages:** Browse older and newer pages without being moved away when
  new output arrives. The latest-messages control indicates when the latest
  page has changed.
- **Response navigation and copying:** Move between assistant responses,
  including across page boundaries, and copy response text separately from
  reasoning and tool activity. Focus stays where you moved it if a page
  finishes loading afterward.
- **Large messages and output:** Read long messages, tool input and output,
  and shell output in segments. Copying a segmented item copies its complete
  available text rather than only the visible segment.
- **Streaming output:** Copying long or unfinished code blocks now uses the
  correct message and the text currently available, including as output grows.

### Questions, keyboard, and feedback

- **Question context:** Expand or collapse additional context on a question
  or an individual field. Choose whether context starts open or closed for
  clients connected to the same backend.
- **Keyboard navigation:** Navigate the menu bar, session actions, tabs, and
  individual responses with additional keyboard controls. The thinking
  selector and input dialogs also have clearer controls and labels.
- **Speech and sound:** Set the progress announcement interval and style,
  choose whether sound comes before or alongside speech, and mute sounds or
  automatic progress speech separately during a run.
- **Timed input:** Customize countdown warnings for timed extension dialogs,
  or turn the countdown and warnings off.

### Providers and settings

- Choose a shared Pi profile, a Goldfinch-managed profile, or an existing
  profile directory for the backend. Profiles take effect after a backend
  restart; credentials, settings, and sessions are not copied between them.
- Updated the bundled Pi to 1.12.0. Device-code sign-in now shows a copyable
  URL and can open a provider's pre-filled sign-in page when available.
- Provider sign-in results and errors remain visible when a pending sign-in
  dialog is clicked outside.

### Reliability improvements

- **Uncertain sends:** When a send might have succeeded, Goldfinch preserves
  the draft and warns you to review the conversation before retrying instead
  of automatically repeating it. Uploaded files are retained when their send
  outcome is uncertain.
- **Edits during sending:** If a draft changes while its message is being
  sent, Goldfinch warns that the remaining draft may still contain sent text.
- **Session recovery:** A failed switch retains the workspace path, and saved
  local drafts remain available when a session cannot be reopened.
- **Session discovery:** Sessions in configured storage folders and their
  immediate subfolders are more reliably discovered, including folders that
  overlap and project-configured sessions from earlier visits.
- **Deletion recovery:** If a session deletion or cleanup cannot be confirmed,
  the recovery dialog retains the uncertainty and asks you to check the
  session instead of implying deletion did not happen.
- **Background requests:** Pending requests remain visible in notifications
  even when no conversation is selected.
- **Desktop updates:** If shutdown fails during an update, retrying preserves
  the pending update. Force quit warns that it cancels the installation.

### App information and diagnostics

- **App Info** shows application and runtime information and provides a
  copyable diagnostic summary.
- Full conversation-event logging is separately opt-in and may contain
  sensitive information; review logs before sharing them. On Linux, new
  payload logs are stored in a private subdirectory of the run's log folder.

## 0.1.0

- Initial public release.
