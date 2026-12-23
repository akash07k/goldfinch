# Goldfinch

Goldfinch is a full-featured, accessibility-focused desktop interface for AI
coding agents and harnesses. It currently supports Pi, with plans to support
others. It offers concurrent sessions, tools and extensions, provider
management, and optional remote frontends.

## Install

Goldfinch targets Windows x64. It requires the Microsoft Edge WebView2 Runtime
and the x64 Visual C++ v14 Redistributable. Download
`Goldfinch-win-Portable.zip` from the project's
[releases](https://github.com/akash07k/goldfinch/releases), extract the
complete archive, and run `Goldfinch.exe`. No installer or separate Pi, Bun,
or Node installation is required. Some Pi tools and extensions need additional
system tools.

Packages are unsigned. Windows may show a SmartScreen or publisher warning.
Verify that you obtained the package from the intended release before running
it. Unsigned files do not independently authenticate the publisher.

## Start a conversation

Open **Provider management** to configure a provider and model, then create a
session and select its working directory. Goldfinch shares Pi configuration,
credentials, resources, trust decisions, and session history with Pi CLI.
Changes in either application can affect the other.

If you still use Pi's legacy credential files and have no `auth.json`, start
Pi CLI and confirm its credential import before opening Goldfinch. Goldfinch
may create an empty `auth.json`, preventing Pi's later automatic import.

Closing the window hides Goldfinch in the tray. Choose **Quit** from the tray
to stop it. See the [user guide](docs/user-guide.md) for sessions, shortcuts,
accessibility, providers, remote connections, and data storage.

## Updates and troubleshooting

Open **Updates** in the toolbar for desktop and connected backend update
options. Velopack portable packages offer separate **Check for updates**,
**Download update**, and **Install and restart** actions. Updates use public
GitHub Releases without a GitHub account. A package built from source uses
manual replacement. Back up `data`, quit Goldfinch, and replace the complete
package rather than mixing files from different builds. See the
[update and recovery guide](docs/user-guide.md#velopack-updates).

For startup or connection problems, check the prerequisites and use the
diagnostic and recovery actions described in the
[user guide](docs/user-guide.md#settings-and-diagnostics).

The standalone backend and optional local network access do not authenticate
users. Anyone who can reach the backend can access its data and run tools as
the backend user. Restrict access with a trusted network or authenticated
proxy before enabling network access.

## Documentation

- [User guide](docs/user-guide.md)
- [Development and builds](docs/development.md)
- [Architecture](docs/architecture.md)
- [Backend integration notes](docs/backend.md)
- [Changes](CHANGELOG.md)

## License

Goldfinch is licensed under the [GNU Affero General Public License, version 3 or
any later version (AGPL-3.0-or-later)](LICENSE).
See [credits](CREDITS.md) for Pi's license notice. Other bundled components
have their own licensing terms.
