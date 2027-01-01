# Development

Source is grouped by responsibility:

- `apps\web\src` contains the interface, including composer, sessions,
  transcript, settings and shared components.
- `apps\backend\src` contains Pi integration, server routes, runtime and
  storage. `main.ts` starts the desktop-owned backend; `standalone.ts` starts
  the independently managed backend.
- `apps\desktop\src-tauri\src` contains native lifecycle, backend control,
  frontend commands, feedback and supporting modules. Rust module names
  remain declared in `lib.rs`; Cargo integration tests stay in `tests`.
- `packages\contracts\src` contains shared contracts, with `index.ts` as
  the package entry point.
- `tools` contains the portable, standalone, release and Prism build scripts,
  the source line-limit checker, and shared test helpers.

## Prerequisites

Use Windows x64 with the WebView2 Runtime, Bun 1.5.0, Node.js, Rust, Cargo and
Clippy 1.100.0 or newer, and the Visual Studio C++ build tools with the MSVC
environment initialized.
The portable builder requires Bun 1.5.0 exactly.

The Velopack SDK and CLI are kept together at the latest stable release,
1.2.161. WebView2 uses `windows` and
`windows-core` 0.62, which are also retained for the apartment-bound shell
recycle callback. The other Windows bindings use 0.101. The GTK build
dependency `cfg-expr` pins `target-lexicon` to 0.13.5.

The update client's `ureq` 3.6 TLS default uses AWS-LC rather than ring.
On Windows x64, AWS-LC uses its bundled prebuilt NASM objects if NASM is not
available; install NASM to compile the assembly locally.

## Prism

Goldfinch speaks through [Prism](https://github.com/ethindp/prism), which Cargo
does not compile. A native build that finds no `target\prism\prism.dll`
downloads the latest stable Prism release and builds it there; later builds
reuse it. This needs Git, network access, and the C++ CMake tools component of
the Visual Studio build tools, which provides CMake and Ninja. Builds copy the
DLL into a `speech` folder beside `goldfinch.exe`, and Goldfinch loads it from
there when it starts speech. To rebuild Prism
from the current latest stable release, run:

```text
vp run release:prism
```

To try changes that are not in a stable release yet, build the newest upstream
source instead:

```text
vp run release:prism:source
```

That DLL stays in use until you run `vp run release:prism` again or delete
`target\prism` in the repository. `cargo clean` does not remove it when
`CARGO_TARGET_DIR` is set. Builds from a clean checkout use the stable release.

## Build and test

Builds are compiled without debug information or PDB files, so a native
debugger cannot step through the Rust source.

The application version comes from `apps\desktop\src-tauri\Cargo.toml`.
Tauri and the portable builder use that same version.
Release desktop builds use Tauri's production protocol and remap common
build paths in Rust and MSVC output. Inspect each release artifact for paths
and other private data before distribution.

From the repository root, install the locked dependencies:

```text
vp install --frozen-lockfile
```

Repeat the frozen-lockfile setup when dependency inputs change. Package builds
require the installed workspace dependencies and locally available locked
Cargo dependencies.

Run these project tasks from the root:

```text
vp run --no-cache check
vp run --no-cache test
vp run --no-cache check:native
vp run --no-cache build:portable
```

For project tasks, the global `vp` command uses the project's local Vite+
toolchain. Without a global installation, run `bun install --frozen-lockfile`
instead, then replace `vp` in the task commands with `bunx --no-install vp`.
The `--no-cache` flag makes Vite+ execute the tasks instead
of replaying cached results; Cargo still uses its own build cache.

On Windows, the native test step in `check:native` and local releases first
prepares the tests. If preparation fails, neither signal plays. Otherwise, it
plays three high beeps, waits five seconds, and then runs tests that can show
and focus windows. Three low beeps indicate that the test run has finished,
including when it fails. An interrupted or forcibly terminated run may not
play the completion signal. Running `cargo test -p goldfinch` directly bypasses
these signals.

If native builds fail because Windows build tools cannot create files in a
long build path, set `CARGO_TARGET_DIR` to a shorter absolute directory and
rerun the command in the same shell. Portable and local release builds use
that target directory as well.

## Android app

The Android build needs Bun, a Java 17 JDK, and the Android SDK platform 37.
From the repository root, build an APK on Windows with:

```powershell
vp run build:android:debug
vp run build:android:release
```

The debug APK is written under `apps\android\app\build\outputs\apk\debug`
and the release APK under `apps\android\app\build\outputs\apk\release`.
The debug app has a separate application ID and can be installed alongside the
release app. These commands do not publish an APK.

The release build uses the Android debug key unless a custom signing key is
configured. A debug-signed APK is for testing, not distribution.

### Configure an Android release key

Use an existing keystore and key, or create a new keystore outside the
repository. For example, with the JDK's `keytool` on `PATH`, replace the path
and alias below with your own and run:

```powershell
keytool -genkeypair -storetype PKCS12 -keystore "C:\path\to\goldfinch-release.p12" -alias goldfinch-release -keyalg RSA -keysize 3072 -validity 10000
```

`keytool` prompts for the keystore password and certificate details. For the
PKCS12 keystore created by this command, use the same password for the key.
Keep a secure backup of the keystore, alias, and passwords: an installed app
cannot normally be updated with an APK signed by a different key.

Choose one of the following ways to configure signing. Do not commit the
keystore or credentials. The build reports whether it is using a custom key
or the debug key.

#### Environment variables

Set all four variables in the PowerShell session that will run the build:

```powershell
$env:GOLDFINCH_ANDROID_KEYSTORE = "C:\path\to\goldfinch-release.p12"
$env:GOLDFINCH_ANDROID_KEY_ALIAS = "goldfinch-release"
$storePassword = Read-Host "Keystore password" -AsSecureString
$env:GOLDFINCH_ANDROID_KEYSTORE_PASSWORD = [System.Net.NetworkCredential]::new("", $storePassword).Password
$keyPassword = Read-Host "Key password" -AsSecureString
$env:GOLDFINCH_ANDROID_KEY_PASSWORD = [System.Net.NetworkCredential]::new("", $keyPassword).Password
Remove-Variable storePassword, keyPassword
vp run build:android:release
```

Use the actual keystore path, alias, and passwords. The password variables are
available as plaintext to processes launched from that session; do not print
them or share logs containing credentials. The variables are:

- `GOLDFINCH_ANDROID_KEYSTORE`: absolute keystore path.
- `GOLDFINCH_ANDROID_KEYSTORE_PASSWORD`: keystore password.
- `GOLDFINCH_ANDROID_KEY_ALIAS`: signing key alias.
- `GOLDFINCH_ANDROID_KEY_PASSWORD`: signing key password.

#### Local properties file

Alternatively, create the ignored
`apps\android\signing.properties` file. In Java properties files, escape
backslashes in Windows paths and use Java `\u` escapes for non-Latin-1 text.
Relative keystore paths are resolved from `apps\android`. Replace all four
example values with your own:

```properties
storeFile=C:\\path\\to\\goldfinch-release.p12
storePassword=your-keystore-password
keyAlias=goldfinch-release
keyPassword=your-key-password
```

Environment variables take precedence when all four are present. A partial
environment configuration fails the build; if no signing variables are set,
an incomplete properties file also fails instead of falling back to a debug
key. Clear signing environment variables or open a new PowerShell session to
use the properties file. The file contains plaintext credentials; Git ignore
rules are not access control. Protect the file and avoid exposing passwords in
shell history or logs.

#### Verify the release signer

After building, compare the SHA-256 certificate digest shown by the Android
SDK's `apksigner` with the digest shown by `keytool`. Replace the SDK path,
build-tools version, keystore path, and alias:

```powershell
& "C:\path\to\Android\Sdk\build-tools\<version>\apksigner.bat" verify --print-certs "apps\android\app\build\outputs\apk\release\app-release.apk"
keytool -list -v -keystore "C:\path\to\goldfinch-release.p12" -alias goldfinch-release
```

### Android versioning

The Android version name follows the desktop version, including prerelease
identifiers. The version code in `apps\android\app\build.gradle.kts` is
maintained separately: increase it for every APK distributed as an update,
including prereleases.

### Android tests

To run the Android unit tests and lint as well as build the debug app:

```powershell
cd apps\android
.\gradlew.bat --no-daemon testDebugUnitTest assembleDebug lintDebug
```

The Gradle wrapper downloads its configured distribution and dependencies when
needed. Google Play requires an Android App Bundle for new apps; these commands
build APKs only.

## Standalone build

To build on each target operating system, use Bun 1.5.0 and a Node.js
runtime compatible with the project's Vite+ toolchain. Install the locked
workspace dependencies from the repository root:

```text
bun install --frozen-lockfile
```

Then run the standalone build from the same directory:

```text
bunx --no-install vp run build:standalone
```

The output is `dist\standalone` on Windows or `dist/standalone` on Linux.
To choose another location, append `--output` and an absolute directory path.
A rebuild may overwrite files in `web`, `pi`, `sounds`, and `photon`, as well
as the backend executable, `LICENSE`, and `CREDITS.md`; these are reserved
generated paths.
Do not keep your own files there. Rebuilds preserve `data`, `config.toml`,
and unrelated files outside those paths. Unreferenced generated assets may
remain after a rebuild. Stop the backend before rebuilding in its
package directory.

## Portable and Velopack packages

The portable build compiles the frontend, backend, and release shell and stages
the package at
`dist\portable\Goldfinch`.

To build a Velopack portable ZIP and release packages, install the CLI with
the .NET 9 SDK or newer:

```text
dotnet tool install --global vpk --version 1.2.161 --allow-roll-forward
```

The CLI targets .NET 8. The roll-forward option permits it to use an installed
newer major runtime if .NET 8 is unavailable. With the .NET 8 SDK and runtime
installed, omit `--allow-roll-forward`. Ensure the .NET tools directory is on
`PATH`. The builder checks the CLI version and reports an error if it does not
match the required version. Run `vp run build:velopack`. Stable output is
written to `dist\velopack\stable`, and prerelease output to
`dist\velopack\prerelease`. Keep the prior full package and its
`releases.win.json` feed in the matching output directory for delta generation.
Stable output must not contain prerelease packages. The builder creates a fresh
application payload and does not include data from an existing portable package.
It does not publish a GitHub release. The package's release notes come from the
current version's `CHANGELOG.md` section. A stable version without a section yet,
and every prerelease, uses `Unreleased`.

The build fails if the output directory already has the full package for the
current version. To rebuild that version, first delete its full and delta
`.nupkg` files there. If no `.nupkg` files remain, also delete
`releases.win.json`.

For a debug fixture, run:

```text
bun --no-install tools\portable\build.ts --debug --velopack
```

Its output is separate under `dist\debug-velopack`.

The package builders compile the backend with the installed Bun runtime and
stage Pi assets without the full production dependency tree. The
Bun and Cargo build steps do not install packages or run dependency lifecycle
scripts; Cargo builds offline, although a missing Prism DLL is still
downloaded. The Velopack CLI update check is disabled
during packaging. If the builder reports missing or incompatible workspace dependencies,
repeat the frozen-lockfile setup, then retry. If Cargo's offline build reports
missing dependencies, `cargo fetch --locked` can populate its cache before
retrying; fetching may use the network.

The builder replaces all generated package files while preserving `data`.
The package includes the `speech` folder and Goldfinch's `LICENSE` and
`CREDITS.md`.
Quit Goldfinch completely
before rebuilding; closing the window only hides it to the tray.
If replacement is interrupted, rebuild before using the package. Concurrent
package builds are rejected. If a build reports a stale
`dist\.goldfinch-build.lock`, first confirm that no package build is running,
then remove that lock file and retry.

## Releases

### Preparing a release

To draft notes from `feat` and `fix` commit subjects since the highest merged
stable release tag, run `vp run release:notes` from the repository root. It
writes a draft under `Unreleased` in `CHANGELOG.md`. If notes already exist, it
asks before appending; check for duplicates, especially on reruns. Review and
edit the draft before releasing: commit subjects may not be suitable for
publication. If there is no merged stable tag, keep the manually curated notes
for the first release.

Review the `Unreleased` entries in `CHANGELOG.md` before preparing a release.
Changelog edits may be uncommitted; if they are staged, the release commit
includes them. Resolve any mixture of staged and unstaged changelog changes
first. `Cargo.lock` and desktop `Cargo.toml` must have no uncommitted changes.
The checked-out branch needs a configured upstream for pushing, and the
authenticated GitHub CLI (`gh`) needs access to its single push destination.
Run from the repository root:

```text
vp run release
```

The command suggests a version from Conventional Commit messages since the
release baseline, or the current application version when no release tag
exists. Confirm or enter the desired version. Prereleases use the cumulative
`Unreleased` notes; a stable release moves those notes into its versioned
section. Release notes must not be empty; an existing version section can
provide notes for the first stable release. The command updates the version
files and, for a stable release, the changelog. It commits the release changes
and creates a `v<version>` tag only after showing the notes and asking for
confirmation. Unrelated staged changes are preserved. For a first release
whose files already match, the release commit is empty.
It asks before pushing the branch and tag together to the configured
upstream; it does not force-push.

If the selected version already has a local or remote tag or a GitHub
release, the command displays what exists and asks for explicit confirmation
before deleting it. A published release and its assets can be deleted this
way; the release commits are retained. The command stops if the existing
release or tags change while awaiting confirmation.

If the push is declined or fails, inspect the reported commit and tag before
using the printed command to push later. If preparation fails earlier, inspect
the release files, commit, and tag before retrying.

A matching tag push starts the release workflow, which tests and builds
Windows x64 Velopack and standalone packages and a Linux x64 standalone
package. CI also runs on branch pushes and pull requests, with independent
Windows and Linux checks running in parallel. For native code, push and pull
request runs test only the library. The nightly schedule, manual dispatch, and
release workflow run the full native tests, the embedded frontend test, and the
Velopack integration test. The release workflow waits for all Windows and Linux
CI checks before packaging. It inspects the artifacts, validates the draft
notes, assets, and feed, and publishes the release only after those steps
succeed. Runs for the same tag
are serialized. Do not edit or publish a draft while its run is active:
GitHub's checks and mutations are not atomic. If publishing fails, use
**Re-run failed jobs** so that publishing reuses the packages already built.
Re-running all jobs rebuilds them, and publication stops if the draft holds
different or incomplete assets; delete those assets or the draft before
retrying. For a later release, the eligible previous full package
is downloaded for delta creation and validation, but is not uploaded again.
Packages are unsigned.

To build and publish from Windows instead, run:

```text
vp run release:local
```

This requires Windows x64, Bun 1.5.0, Rust and Cargo, Windows system tar, Git
for Windows with GNU tar and gzip, the Velopack CLI above, and an authenticated
GitHub CLI (`gh`) with access to the branch's single push destination and
permission to dispatch Actions workflows. The CI workflow must exist on the
repository's default branch. The command prepares a release commit and a
local-publication tag, then builds both
Windows assets and a cross-compiled Linux standalone package from that tagged
revision in a temporary checkout. It runs the Windows release checks and
inspects the artifacts before asking whether to push the branch and tag.
After the push, it dispatches and waits for hosted checks on the tagged commit
before publishing. It does not force-push. Network access is needed for
dependencies, GitHub, and, when not cached, the Linux Bun runtime.

WSL is not required by default. To run Linux checks and exercise the generated
Linux package in WSL before publication, use:

```text
vp run release:local -- --wsl-checks
```

This option requires a Linux x64 WSL environment with Bun 1.5.0, Git, and
tar. A failed or unavailable requested check stops publication. A
local-release tag does not start a release build, publisher, or checks on
GitHub Actions by itself. The local command dispatches a CI run for the
tagged commit that it can identify and waits for it to pass. These hosted
checks do not execute the Windows-built Linux package.

If publication of a prepared release is declined or fails, inspect the
reported tag and any draft before retrying with
`vp run release:local -- --resume <tag>`. The tag must still point to the
current branch's HEAD. The retry rebuilds the assets; add `--wsl-checks` when
Linux checks are required. If rebuilt assets differ from assets already in a
matching draft, the command lists the conflicts and asks before deleting and
replacing them. Other incompatible drafts are left unchanged.

## Cleaning up build output

Run `vp run cleanup` to remove Goldfinch's development build, test, and
incremental artifacts. The next development build will take longer. Release
builds and the portable package are not removed.

## Asking a running app to quit

Local Windows processes in the same session and at a compatible integrity
level can request the same graceful Quit as the tray menu by finding the window
marked `Goldfinch.Desktop.OwnerWindow` and posting the registered
`Goldfinch.Desktop.Quit` message. This message is not authenticated. Posting
it only queues a request; wait for the Goldfinch process to exit before
replacing files.

## Debugging the interface

WebView2 developer tools are available in debug builds, not the release
portable package. Quit any running Goldfinch instance completely, then build
from the repository root:

```text
vp run build:debug
```

Run `dist\debug\Goldfinch\Goldfinch.exe`. Press Ctrl+Shift+I to open
DevTools, or choose Inspect from a standard WebView context menu. Goldfinch's
custom session menus do not offer Inspect.

The debug package has its own adjacent Goldfinch `data` directory, which the
builder preserves. It uses the normal Pi configuration and sessions unless
you select different Pi paths. It does not replace the release package.
The debug shell does not open a console; use the logs described below for
diagnostics.
Quit Goldfinch from the tray before rebuilding or switching between debug
and release packages; closing the window only hides it.
