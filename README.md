# Goldfinch

**Drive your AI agent from the keyboard, and hear it work.**

Goldfinch is a full-featured, accessibility-focused desktop interface for AI
agents and harnesses. It currently supports Pi, with plans to support others.
Pi is known as a coding agent, but with tools, skills and extensions it can take
on almost any task on your computer.

Goldfinch is free and open source (AGPL).

[Download the latest Goldfinch zip](https://github.com/akash07k/goldfinch/releases/latest/download/Goldfinch-win-Portable.zip)
for Windows 11 (x64).

## Why Goldfinch

The way we work has changed. Agents now read, write and get things done
alongside us, far beyond code. But that future is not much use if you can't get
into it.

I use a screen reader. I tried the terminals, which were hard to follow and no
joy to work in. I tried the companion apps, when they existed at all. Too many
are inaccessible, buggy or half-finished.

I was tired of working around my tools. So I built the one I wanted:
Goldfinch. It is powerful, full of features, highly customizable, and built so
that using it with a keyboard and screen reader feels natural. I use it daily
with NVDA.

Goldfinch starts with Pi, because I use it all the time. It is simple,
extensible, capable and, in my experience, very cost efficient. More agents and
harnesses will follow.

## Pi is built in

You don't need to install Pi. Goldfinch includes it.

Already use Pi? That's fine too. Goldfinch picks up your providers, sign-ins,
extensions, skills, trust choices and sessions, and you can keep using Pi in the
terminal. Changes in one show up in the other. Extensions that draw their own
terminal screens may not work in Goldfinch.

For the agent to run commands, install
[Git for Windows](https://git-scm.com/download/win), which provides Bash. To use
PowerShell instead, open Settings, choose **Edit Pi settings**, enter `-bash`
and `+powershell` on separate lines under **Default tools**, then restart
Goldfinch. Your own `!` and `!!` commands still need Bash.

## Install and get started

Goldfinch currently targets Windows 11 (x64). No installer, Bun or Node
installation is required.

Goldfinch is free, but you need a model: an account or API key with a provider,
which may cost money, or a local llama.cpp model.

1. [Download the latest Goldfinch zip](https://github.com/akash07k/goldfinch/releases/latest/download/Goldfinch-win-Portable.zip)
   and extract the complete archive.
2. Run `Goldfinch.exe`.
3. Open **Provider management** to configure a provider and model.
4. Press Ctrl+N and choose a working folder.
5. Type a message and press Enter.

Press Ctrl+/ at any time to see the keyboard shortcuts.

Packages are unsigned, so Windows may show a SmartScreen warning. Download
Goldfinch only from this repository's
[releases page](https://github.com/akash07k/goldfinch/releases), where you can
also find older versions.

Closing the window hides Goldfinch in the tray. To stop it, choose **Quit
Goldfinch** from the tray, or press Alt+Ctrl+X while it is in the foreground.

## Highlights

- Run several sessions at once and switch between them while they work.
- Hear progress, replies and questions without hunting for them.
- Sign in to providers, pick models and change settings inside the app.
- Manage MCP servers, Pi packages and local llama.cpp models.
- Revisit, branch and export any conversation.
- Connect from another computer through the desktop app or a browser.

## Accessibility

Accessibility is the starting point of Goldfinch, not something extra or an
afterthought. It is built for NVDA, JAWS and Narrator.

### Speech, braille and sound

- With NVDA and JAWS, the desktop app also speaks about local work while you are
  in another window, with braille where supported. It does not do this for
  remote backends. Narrator gets announcements only while Goldfinch is in front.
- While a response is running, Goldfinch tells you it is still working. Choose
  how often, or turn it off.
- Pick a personality for those progress messages, such as Finch, Calm, Witty,
  Space, Detective or Plain.
- Sound cues mark events such as sending, tool use, completion and errors. Use
  a built-in theme or your own WAV files.
- A Notifications panel keeps the history, so a missed message is not lost.

### Keyboard first

- Ctrl+/ opens the list of keyboard shortcuts.
- Alt+1 through Alt+0 preview the ten most recent messages. Press twice to move
  to that message.
- Alt+A moves to the latest assistant message, and Alt+U to your latest
  message.
- F4 announces activity and queues. Shift+F4 announces the model, thinking
  level and context usage.
- F9 repeats the latest announcement.
- Alt+Ctrl+F9 repeats the latest announcement from any application.
- Ctrl+K searches sessions, and Ctrl+1 through Ctrl+0 open pinned ones.
- Shift+Escape stops the response.
- Alt+Shift+G brings the desktop app forward from any other application.
- Alt+Ctrl+X quits the desktop app completely while it is in the foreground.

### Calm and safe

- Reasoning and tool calls are grouped and collapsed, so they don't bury the
  replies. Alt+R opens the latest reasoning.
- Unsent text is saved on your computer, and Goldfinch warns you before
  quitting if work could be lost.

### Made to suit you

Choose how times are read, how long message previews are, how Markdown headings
are levelled, which key sends a message, and whether questions appear in a
dialog or in the conversation.

See the [user guide](docs/user-guide.md#keyboard-shortcuts) for every shortcut
and the [announcement settings](docs/user-guide.md#announcements).

## Features

### Conversations

- Steer a response while it runs, or queue a follow-up for afterwards.
- Attach files and images, or paste them in.
- Type `/` for commands, skills and prompt templates, and `@` for file paths.
- Run shell commands with `!`, or `!!` to keep the output out of the model's
  context.
- Answer the agent's questions when you are ready, including from a session in
  the background.
- Start fresh with `/clear` or `/fresh`, shrink long context with `/compact`,
  or prepare a new session with `/hand-off`.

### Sessions and history

- Browse sessions grouped by folder, search them, pin and reorder them.
- Open the session history tree with `/tree` to label, search and return to
  earlier points without losing anything.
- Edit your latest message to take the conversation another way.
- Fork, clone and import sessions, and export to HTML or JSONL.
- Deleted sessions go to the Recycle Bin by default.

### Providers and models

- Sign in with an account or add an API key for GitHub Copilot, OpenAI and
  Codex, Anthropic (Claude), Google Gemini, xAI (Grok), DeepSeek, OpenRouter,
  Cloudflare, Hugging Face, Meta, Azure and the other providers Pi supports.
- Add your own compatible providers and models.
- Switch model and thinking level per session, and see context and usage.
- Run local models with llama.cpp: load and unload them, and search and
  download from Hugging Face.

### Tools and customization

- Use Pi extensions, skills and prompt templates.
- Manage MCP servers and install, update or remove Pi packages.
- Edit Pi settings and system prompts.
- Decide which project folders may load their own resources. This is not a
  sandbox: tools and extensions can still act on your files.

### Remote access

Run Goldfinch's backend on Windows or Linux, or share the one in your desktop
app. Connect from another desktop app or a desktop Chromium browser, and watch
or continue the same conversation from more than one place. See
[remote backends](docs/user-guide.md#remote-backends).

The standalone backend and optional local network access do not currently
authenticate users. Anyone who can reach the backend can access its data and
run tools as the backend user. Restrict access with a trusted network or
authenticated proxy before enabling network access. Connections also use plain
HTTP, which is not encrypted, unless you put HTTPS in front.

[Tailscale](https://tailscale.com) is a simple way to reach Goldfinch from your
other computers without opening it to the internet. It encrypts the traffic
between them. Install it on both, then open `http://<machine-name>:9191` for a standalone backend, or port `4771` for
the desktop app with network access enabled. Anyone on your Tailscale network
who can reach that port has full access, and your local network may reach it
too.

## Privacy and your data

Goldfinch has no telemetry or analytics of its own and doesn't send your logs
anywhere. Your messages, attachments and anything the agent reads go to the
model provider you choose. Extensions and MCP servers you add can send data
elsewhere.

Settings and logs are in the `data` folder beside the app. Pi keeps sign-ins
and sessions in `~\.pi\agent`.

## Updates and troubleshooting

Press Alt+; to move to the main toolbar, then open **Updates** for desktop and
connected backend update options. Portable release packages offer separate
**Check for updates**, **Download update**, and **Install and restart** actions.
Updates use public GitHub Releases without requiring a GitHub account. A package
built from source uses manual replacement. Back up `data`, quit Goldfinch, and
replace the complete package rather than mixing files from different builds.
See the [update and recovery guide](docs/user-guide.md#velopack-updates).

For startup or connection problems, use the diagnostic and recovery actions
described in the [user guide](docs/user-guide.md#settings-and-diagnostics).

## Roadmap

An Android app comes first. See the [roadmap](ROADMAP.md) for what else is
planned.

## Feedback

Found something hard to use with a keyboard or screen reader? That's a bug.
Please [open an issue](https://github.com/akash07k/goldfinch/issues/new/choose).
Pull requests are welcome. For a larger change, open an issue first so we can
agree on the approach. Report security problems privately, as described in the
[security policy](SECURITY.md).

## Documentation

- [User guide](docs/user-guide.md)
- [Development and builds](docs/development.md)
- [Architecture](docs/architecture.md)
- [Backend integration notes](docs/backend.md)
- [Changes](CHANGELOG.md)

## License

Goldfinch is licensed under the [GNU Affero General Public License, version 3 or
any later version (AGPL-3.0-or-later)](LICENSE).
See [credits](CREDITS.md) for Pi and Prism. Other bundled components have
their own licensing terms.
