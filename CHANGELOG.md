# Changelog

Notable user-facing changes are recorded here by release. Entries under
Unreleased describe changes that have not yet been published.

## Unreleased

## 0.2.0

### New ways to work

- **Chats without a folder:** Start a general-purpose chat without choosing a
  project, or start a workspace session in a specific directory. Chat working
  directories are not a sandbox.
- **Conversation tabs:** Keep several conversations open, switch between them,
  and use the reorganized menus and session tree to find session actions.
- **Long conversations:** Browse message pages, navigate and copy individual
  responses, and read very large messages and tool output in segments. The
  latest-messages control now indicates when new content arrives.

### Questions, speech, and navigation

- Questions can include expandable context, with a shared preference for
  whether that context starts open or closed.
- Customize timed-input countdown warnings, progress announcements, and the
  order of speech and sounds. Mute sounds or automatic progress speech
  separately during a run.
- Navigate menus, tabs, session actions, and responses with additional keyboard
  controls. Input dialogs have clearer ordering and labels.

### Settings and diagnostics

- Choose a shared Pi profile, a Goldfinch-managed profile, or an existing
  profile directory for the backend. Goldfinch does not copy credentials,
  settings, or sessions between profiles.
- Updated the bundled Pi to 1.12.0. Device-code sign-in shows a copyable URL
  and can open a provider's pre-filled sign-in page when one is available.
- The new App Info dialog shows runtime information and a copyable diagnostic
  summary. Full conversation-event logging is separately opt-in and may
  contain sensitive information; review logs before sharing them.

### Reliability improvements

- Drafts and question submissions are better protected when a send or response
  has an uncertain outcome. Uncertain sends are not automatically repeated;
  review the conversation before retrying.
- Improved session discovery, background request notifications, deletion
  recovery, streamed-text copying, and desktop shutdown behavior.

## 0.1.0

- Initial public release.
