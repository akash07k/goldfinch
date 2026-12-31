# Goldfinch

**Drive your AI agent from the keyboard, and hear it work.**

Goldfinch is a full-featured, accessibility-focused desktop interface for AI
agents and harnesses. It currently supports [Pi](https://pi.dev), with plans to
support others. Pi is known as a coding agent, but with tools, skills and
extensions it can take on almost any task on your computer.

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

## What you can do with it

An agent does more than chat. You describe a task in plain words, and it can
read and change files and run programs to get it done. Some things you can ask:

- **Code:** Anything from a one-line script to work across a large, complex
  project. See
  [Coding](#coding-from-small-scripts-to-the-largest-and-most-complex-projects).
- **Writing and documents:** "Proofread report.md and list what you changed," or
  "Summarise the notes in this folder."
- **Files:** "Rename these photos by the date they were taken," or "Find
  duplicate files here."
- **Data:** "Total the expenses in this CSV file by month."
- **Your computer:** "Find out why this program won't start," or "Write a script
  that backs up this folder."
- **Image descriptions:** Paste a screenshot, photo or chart and ask "Describe
  this image" or "Read me the text in this screenshot." This needs a model that
  can read images.
- **Learning:** "Explain this to me like I'm new to it," then keep asking.

To give the agent a file, copy it in File Explorer and press Ctrl+V in the
message box, or press Ctrl+U to choose files. A screenshot or copied image can be
pasted straight in. You can attach any type of file, though the agent may need
extra tools to read some of them. If a file can't be pasted, press Ctrl+U
instead.

Add [skills](#how-do-i-add-skills), extensions, Pi packages or MCP servers to
connect the agent to more, such as web search and other services. Results depend
on the model and on the tools on your computer, so check important work, and keep
copies of files that matter.

### Coding, from small scripts to the largest and most complex projects

The agent works directly in your project folder, so it can take on quick jobs as
well as long ones that touch many files:

- **Small tasks:** "Explain what this function does," or "Write a script that
  renames these log files."
- **Everyday work:** "Find out why this test fails and fix it," or "Add tests for
  the parser."
- **Larger changes:** "Plan how to add a dark theme, then build it step by step,"
  or "Move this project to the new version of this library and fix what breaks."
- **Complex projects:** "Explain how this codebase fits together," or "Review my
  changes before I commit them."
- **Starting from nothing:** "Build a small web app to track my reading list."

For a big job, ask for a plan first, check it, then work in steps. You can steer
the agent while it works, run several sessions at once, and compact a long
conversation. How well it handles complex work depends a lot on the model. Keep
your code in version control: the agent doesn't ask before running commands, and
going back in a conversation doesn't undo changes to files.

## Pi is built in

[Pi](https://pi.dev) is an open source agent harness from
[Earendil Works](https://github.com/earendil-works): the program that sends
your request to an AI model and lets the model use tools, such as reading and
editing files and running commands. You can shape it with extensions, skills and
packages. Pi does the agent's work, and Goldfinch is how you drive it.

You don't need to install Pi. Goldfinch includes it.

Already use Pi? That's fine too. By default, Goldfinch uses your shared Pi
profile, including providers, sign-ins, extensions, skills, trust choices and
sessions. You can also select another backend profile. Changes to a shared
profile can affect Pi in the terminal. Extensions that draw their own terminal
screens may not work in Goldfinch.

For the agent to run commands, install
[Git for Windows](https://git-scm.com/download/win), which provides Bash. To use
PowerShell instead, open Settings, choose **Edit Pi settings**, enter `-bash`
and `+powershell` on separate lines under **Default tools**, then restart
Goldfinch. Your own `!` and `!!` commands still need Bash.

## Install and get started

Goldfinch currently targets Windows 11 (x64). No installer, Bun or Node
installation is required.

Goldfinch is free, but you need a model: an account or API key with a provider,
which may cost money, or a model server you run, such as llama.cpp or Ollama.

1. [Download the latest Goldfinch zip](https://github.com/akash07k/goldfinch/releases/latest/download/Goldfinch-win-Portable.zip)
   and extract the complete archive.
2. Run `Goldfinch.exe`.
3. Open **Provider management** to configure a provider and model.
4. Press Ctrl+N and choose a working folder.
5. Type a message and press Enter.

Press Ctrl+/ at any time to see the keyboard shortcuts.

Packages are unsigned, so Windows may show a SmartScreen warning that says
"Windows protected your PC". To continue, choose **More info**, then **Run
anyway**. Download Goldfinch only from this repository's
[releases page](https://github.com/akash07k/goldfinch/releases), where you can
also find older versions.

Closing the window hides Goldfinch in the tray. To stop it, choose **Quit
Goldfinch** from the tray, or press Alt+Ctrl+X while it is in the foreground.

## Common questions

### Does the agent ask before it runs commands?

No. Pi doesn't ask for approval before every tool call, and tools run with your
own permissions, so the agent can read, change and delete what you can. Work on
files you can restore. Choosing a working folder doesn't limit what the agent
can reach, and workspace trust is not a sandbox. See Pi's
[security notes](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/security.md).

### Can I use my ChatGPT, Claude or GitHub Copilot subscription?

Yes. With ChatGPT or GitHub Copilot, sign in with your account, and your plan
decides the limits and models. Claude is different: its built-in sign-in is
billed per token as extra usage, not taken from your plan limits. See
[subscriptions](docs/user-guide.md#subscriptions) for the details and another
option.

You don't need the Codex or Claude Code command-line tools, because Goldfinch
uses Pi to sign in and talk to the provider directly. The exception is the
optional, experimental
[pi-claude-code](https://github.com/earendil-works/pi-claude-code) extension,
which sends Claude requests through Claude Code.

### Can I use OpenRouter, OpenCode or another provider?

Yes. OpenRouter, OpenCode Zen, OpenCode Go, Google, DeepSeek, Mistral, Groq,
Together, Amazon Bedrock and many others are built in: choose one, sign in or
add your credentials, and pick a model. With OpenCode, Goldfinch uses its model
service, not the OpenCode agent. See
[OpenRouter, OpenCode and other providers](docs/user-guide.md#openrouter-opencode-and-other-providers).

### Can I use llama.cpp, Ollama, LM Studio or my own server?

Yes, if it offers an API that Pi supports, such as an OpenAI-compatible one.
Goldfinch doesn't run models itself, so you run the server. With a llama.cpp
server in router mode, you can also load, unload and download models from
Goldfinch. See [llama.cpp models](docs/user-guide.md#llamacpp-models) and
[other model servers](docs/user-guide.md#ollama-lm-studio-and-other-servers).

### Can I use it without the internet?

With a model server on your own computer or network, your messages go to that
server instead of a cloud provider. Some things still use the internet:
Goldfinch checks for updates when it starts and refreshes provider lists, and
downloading models or installing packages from the internet needs a connection.
You can turn off **Automatically refresh provider catalogs** in Providers
settings.

### Do I need to install anything else?

Not to run Goldfinch. Depending on what you do, you may want:

- Git for Windows, so the agent can run commands. You can use PowerShell
  instead; see [Pi is built in](#pi-is-built-in).
- Git and Node.js with npm, to install some Pi packages.
- Programs that a task or MCP server relies on, such as Python.
- A model server such as llama.cpp or Ollama, to run models yourself.

### How do I add skills?

A skill is a folder of instructions, sometimes with scripts, that teaches the
agent how to do a particular job. Goldfinch already uses the skills in
`~\.agents\skills` and `~\.pi\agent\skills`. A built-in way to find and install
skills is coming soon. Until then, you can add them yourself. With a remote
backend, do this on the computer that runs it.

With [Node.js](https://nodejs.org) 22.20 or later, use the
[skills tool](https://github.com/vercel-labs/skills) in PowerShell. You don't
need Pi installed. For example:

```powershell
npx skills add vercel-labs/agent-skills --skill web-design-guidelines -a pi -g
```

Here `-g` makes the skill available in all your projects. You can find more at
[skills.sh](https://skills.sh).

If a Git repository keeps its skills in a `skills` folder, you can also install
it as a Pi package. Enter its address in Settings > **Manage Pi packages**, or,
if you have Pi installed, run:

```powershell
pi install https://github.com/your-name/your-skills
```

Replace that address with the repository's own. Then start a new conversation or
run `/reload`, and type `/` to find the skill. A skill can tell the agent to run
programs, so install only ones you trust.

### Will it support other agents?

More agents and harnesses are planned, with no dates. Today Goldfinch supports
only Pi, which can already use models from OpenAI, Anthropic, OpenCode and many
others. See the [roadmap](ROADMAP.md).

### Can I use it on Mac, Linux or a phone?

The desktop app is for Windows only. The backend also runs on Linux, and you can
connect to a Windows or Linux backend from a desktop Chromium browser. See
[remote access](#remote-access). An Android app for Android 16 or newer is
available in the source tree and connects to a running backend. See the
[Android guide](docs/user-guide.md#android-app) and
[build instructions](docs/development.md#android-app).

### How do I remove Goldfinch?

Quit Goldfinch and delete its folder, which also removes its settings and logs.
Some data stays behind, mainly in these two folders:

- `%LOCALAPPDATA%\dev.goldfinch.desktop` holds the window's browser data.
- `~\.pi\agent` holds your Pi sign-ins and sessions. It is shared with Pi, so
  delete it only if you no longer need them in either.

If you selected a Goldfinch-managed Pi profile, it is stored in the backend's
data directory and may be removed with that directory. Check it before
deleting the directory.

Pi files in your project folders and models downloaded by your model server can
remain too.

## Highlights

- Keep several session conversations open and switch between them while they
  work.
- Hear progress, replies and questions without hunting for them.
- Sign in to providers, pick models and change settings inside the app.
- Manage MCP servers, Pi packages and local llama.cpp models.
- Revisit, branch and export any session.
- Connect from another computer through the desktop app or a browser, or use
  the source-built Android app.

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
- Ctrl+K searches sessions. Ctrl+1 through Ctrl+0 select conversation tabs;
  Ctrl+Shift+1 through Ctrl+Shift+0 open pinned sessions. Browsers may reserve
  Ctrl+number for their own tabs.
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
are levelled, which key sends a message, whether questions appear in a dialog
or in the conversation, and whether their extra context starts expanded.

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
  Codex, Anthropic (Claude), Google Gemini, xAI (Grok), DeepSeek, Mistral, Groq,
  OpenRouter, OpenCode, Together, Fireworks, Cerebras, NVIDIA, Cloudflare,
  Hugging Face, Meta, Azure, Amazon Bedrock and the other providers Pi supports.
- Add your own compatible providers and models.
- Switch model and thinking level per session, and see context and usage.
- Use a llama.cpp server you run: load and unload models, and search and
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

Settings and logs are in the `data` folder beside the app. The window keeps
browser data, such as unsent drafts, in `%LOCALAPPDATA%\dev.goldfinch.desktop`.
Pi keeps sign-ins and sessions in `~\.pi\agent`.

## Updates and troubleshooting

Press Alt+F9 or Alt+; to move to the main menu bar, then open **Tools** and
**Updates** for desktop and connected backend update options. Portable release packages offer separate
**Check for updates**, **Download update**, and **Install and restart** actions.
Updates use public GitHub Releases without requiring a GitHub account. A package
built from source uses manual replacement. Back up `data`, quit Goldfinch, and
replace the complete package rather than mixing files from different builds.
See the [update and recovery guide](docs/user-guide.md#velopack-updates).

For startup or connection problems, use the diagnostic and recovery actions
described in the [user guide](docs/user-guide.md#settings-and-diagnostics).

## Roadmap

See the [roadmap](ROADMAP.md) for what is planned.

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
- [Domain glossary](GLOSSARY.md)
- [Changes](CHANGELOG.md)

## License

Goldfinch is licensed under the [GNU Affero General Public License, version 3 or
any later version (AGPL-3.0-or-later)](LICENSE).
See [credits](CREDITS.md) for Pi and Prism. Other bundled components have
their own licensing terms.
