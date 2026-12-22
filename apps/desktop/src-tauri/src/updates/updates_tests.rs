use super::*;
use crate::test_deadlines::POSITIVE_WAIT;
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Write},
    net::TcpListener,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        mpsc,
    },
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use velopack::{
    locator::VelopackLocatorConfig,
    sources::{FileSource, UpdateSource},
};

pub(crate) struct Fixture {
    root: PathBuf,
}

static NEXT_FIXTURE: AtomicU64 = AtomicU64::new(0);

impl Fixture {
    fn new() -> Self {
        let root = crate::test_temp::root().join(format!(
            "goldfinch-update-test-{}-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos(),
            NEXT_FIXTURE.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir(&root).unwrap();
        fs::create_dir(root.join("current")).unwrap();
        fs::create_dir(root.join("source")).unwrap();
        fs::write(root.join("Update.exe"), []).unwrap();
        fs::write(
            root.join("current").join("sq.version"),
            "<package><metadata><id>Goldfinch</id><version>0.1.0</version><mainExe>Goldfinch.exe</mainExe><channel>win</channel></metadata></package>",
        )
        .unwrap();
        Self { root }
    }

    fn manager(&self) -> UpdateManager {
        self.manager_with_source(FileSource::new(self.root.join("source")))
    }

    fn manager_with_source(&self, source: impl UpdateSource + 'static) -> UpdateManager {
        UpdateManager::new(
            source,
            None,
            Some(VelopackLocatorConfig {
                RootAppDir: self.root.clone(),
                UpdateExePath: self.root.join("Update.exe"),
                PackagesDir: self.root.join("packages"),
                ManifestPath: self.root.join("current").join("sq.version"),
                CurrentBinaryDir: self.root.join("current"),
                IsPortable: true,
            }),
        )
        .unwrap()
    }

    fn feed(&self, bytes: &[u8]) -> PathBuf {
        use std::fmt::Write as _;

        let filename = "Goldfinch-0.1.1-full.nupkg";
        let digest = Sha256::digest(bytes)
            .iter()
            .fold(String::new(), |mut hex, byte| {
                write!(hex, "{byte:02x}").expect("writing to a string cannot fail");
                hex
            });
        let feed = serde_json::json!({
            "Assets": [{
                "PackageId": "Goldfinch",
                "Version": "0.1.1",
                "Type": "Full",
                "FileName": filename,
                "SHA256": digest,
                "Size": bytes.len(),
                "NotesMarkdown": "- Update notes",
            }]
        });
        fs::write(
            self.root.join("source").join("releases.win.json"),
            feed.to_string(),
        )
        .unwrap();
        self.root.join("source").join(filename)
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        if let Err(error) = fs::remove_dir_all(&self.root) {
            eprintln!("Cannot remove update test fixture: {error}");
        }
    }
}

#[test]
fn ordinary_portable_builds_skip_update_manager_initialization() {
    let fixture = Fixture::new();
    let ordinary = fixture.root.join("ordinary").join("package");
    fs::create_dir_all(&ordinary).unwrap();
    fs::write(ordinary.join("portable"), []).unwrap();
    let updates = Updates::default();
    let result = updates
        .check_in_directory(None, &ordinary, |_| {
            panic!("ordinary portable builds must not initialize the update manager")
        })
        .unwrap();
    assert!(matches!(result, CheckResult::Unsupported));
}

#[test]
fn damaged_managed_packages_still_report_update_errors() {
    let fixture = Fixture::new();
    let current = fixture.root.join("current");
    fs::write(current.join("portable"), []).unwrap();
    fs::remove_file(current.join("sq.version")).unwrap();
    fs::remove_file(fixture.root.join("Update.exe")).unwrap();
    for marker in [
        current.join("sq.version"),
        fixture.root.join(".portable"),
        fixture.root.join("Update.exe"),
    ] {
        fs::write(&marker, []).unwrap();
        let error = Updates::default()
            .check_in_directory(None, &current, |_| Err("Broken managed package".into()))
            .unwrap_err();
        assert_eq!(error, "Broken managed package");
        fs::remove_file(marker).unwrap();
    }
}

#[test]
fn public_github_update_check_does_not_send_credentials() {
    const CHILD: &str = "GOLDFINCH_UPDATE_CREDENTIAL_CHILD";
    const TOKEN: &str = "planted-update-token";
    if std::env::var_os(CHILD).is_none() {
        // A child carries the planted tokens so this process's environment stays untouched.
        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "updates::tests::public_github_update_check_does_not_send_credentials",
            ])
            .env(CHILD, "1")
            .env("GITHUB_TOKEN", TOKEN)
            .env("GH_TOKEN", TOKEN)
            .output()
            .unwrap();
        let stdout = String::from_utf8_lossy(&output.stdout);
        assert!(
            output.status.success() && stdout.contains("running 1 test"),
            "{stdout}{}",
            String::from_utf8_lossy(&output.stderr)
        );
        return;
    }
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let address = listener.local_addr().unwrap();
    let server = thread::spawn(move || {
        let deadline = Instant::now() + POSITIVE_WAIT;
        let (mut stream, _) = loop {
            match listener.accept() {
                Ok(connection) => break connection,
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                    assert!(
                        Instant::now() < deadline,
                        "Update check did not reach the fixture"
                    );
                    thread::sleep(Duration::from_millis(10));
                }
                Err(error) => panic!("Cannot accept fixture request: {error}"),
            }
        };
        stream
            .set_nonblocking(false)
            .expect("make accepted fixture stream blocking");
        stream.set_read_timeout(Some(POSITIVE_WAIT)).unwrap();
        let mut request = Vec::new();
        let mut chunk = [0; 1024];
        while !request.ends_with(b"\r\n\r\n") {
            let count = stream.read(&mut chunk).unwrap();
            assert_ne!(count, 0, "Incomplete fixture request");
            request.extend_from_slice(&chunk[..count]);
        }
        stream
            .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\n[]")
            .unwrap();
        String::from_utf8(request).unwrap()
    });

    let fixture = Fixture::new();
    let source = github_source(
        &format!("http://{address}/owner/repository"),
        ReleaseEligibility::Stable,
    );
    let updates = Updates::default();
    let result = updates.check_with(None, |_| Ok(fixture.manager_with_source(source.clone())));
    let request = server.join().unwrap();
    let Err(message) = result else {
        panic!("An empty fixture feed must not report a successful update check");
    };
    assert!(message.contains("No usable update feed"));
    assert!(!request.to_ascii_lowercase().contains("\r\nauthorization:"));
    assert!(!request.contains(TOKEN));
}

fn github_fixture_feed(version: &str) -> String {
    use std::fmt::Write as _;
    let asset = |version: &str, kind: &str, contents: &str| {
        let digest =
            Sha256::digest(contents.as_bytes())
                .iter()
                .fold(String::new(), |mut hex, byte| {
                    write!(hex, "{byte:02x}").expect("writing to a string cannot fail");
                    hex
                });
        serde_json::json!({
            "PackageId": "Goldfinch",
            "Version": version,
            "Type": kind,
            "FileName": format!("Goldfinch-{version}-{}.nupkg", kind.to_lowercase()),
            "NotesMarkdown": format!("Notes for {version}"),
            "SHA256": digest,
            "Size": contents.len()
        })
    };
    let mut assets = vec![asset(version, "Full", &format!("full {version}"))];
    if version == "0.3.0" || version == "0.4.0-beta.1" {
        assets.push(asset(version, "Delta", &format!("delta {version}")));
    }
    if version == "0.4.0-beta.1" {
        assets.push(asset("0.3.0", "Full", "full 0.3.0"));
    }
    serde_json::json!({ "Assets": assets }).to_string()
}

fn github_release_fixture() -> (String, mpsc::Sender<()>, thread::JoinHandle<Vec<String>>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let address = listener.local_addr().unwrap();
    let (stop, stopped) = mpsc::channel();
    let server = thread::spawn(move || {
        let mut requests = Vec::new();
        let releases = serde_json::json!([
            {
                "name": "preview",
                "prerelease": true,
                "published_at": "2026-01-02T00:00:00Z",
                "assets": [{
                    "name": "releases.win.json",
                    "browser_download_url": format!("http://{address}/preview")
                }, {
                    "name": "Goldfinch-0.4.0-beta.1-full.nupkg",
                    "browser_download_url": format!("http://{address}/preview-full")
                }, {
                    "name": "Goldfinch-0.4.0-beta.1-delta.nupkg",
                    "browser_download_url": format!("http://{address}/preview-delta")
                }]
            },
            {
                "name": "stable",
                "prerelease": false,
                "published_at": "2026-01-01T00:00:00Z",
                "assets": [{
                    "name": "releases.win.json",
                    "browser_download_url": format!("http://{address}/stable")
                }, {
                    "name": "Goldfinch-0.3.0-full.nupkg",
                    "browser_download_url": format!("http://{address}/stable-full")
                }, {
                    "name": "Goldfinch-0.3.0-delta.nupkg",
                    "browser_download_url": format!("http://{address}/stable-delta")
                }]
            }
        ]);
        let deadline = Instant::now() + POSITIVE_WAIT;
        while stopped.try_recv().is_err() && Instant::now() < deadline {
            let (mut stream, _) = match listener.accept() {
                Ok(connection) => connection,
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(10));
                    continue;
                }
                Err(error) => panic!("Cannot accept fixture request: {error}"),
            };
            stream.set_nonblocking(false).unwrap();
            stream.set_read_timeout(Some(POSITIVE_WAIT)).unwrap();
            let mut request = Vec::new();
            let mut chunk = [0; 1024];
            while !request.ends_with(b"\r\n\r\n") {
                let count = stream.read(&mut chunk).unwrap();
                assert_ne!(count, 0, "Incomplete fixture request");
                request.extend_from_slice(&chunk[..count]);
            }
            let request = String::from_utf8(request).unwrap();
            requests.push(request.lines().next().unwrap().to_owned());
            let body = if request.starts_with("GET /api/v3/repos/owner/repository/releases?") {
                releases.to_string()
            } else if request.starts_with("GET /api/v3/repos/owner/newer-stable/releases?") {
                let mut releases = releases.clone();
                releases[1]["assets"][0]["browser_download_url"] =
                    format!("http://{address}/newer-stable").into();
                releases.to_string()
            } else if request.starts_with("GET /preview ") {
                github_fixture_feed("0.4.0-beta.1")
            } else if request.starts_with("GET /stable ") {
                github_fixture_feed("0.3.0")
            } else if request.starts_with("GET /newer-stable ") {
                github_fixture_feed("0.5.0")
            } else if request.starts_with("GET /stable-full ") {
                "full 0.3.0".to_owned()
            } else if request.starts_with("GET /stable-delta ") {
                "delta 0.3.0".to_owned()
            } else if request.starts_with("GET /preview-full ") {
                "full 0.4.0-beta.1".to_owned()
            } else if request.starts_with("GET /preview-delta ") {
                "delta 0.4.0-beta.1".to_owned()
            } else {
                panic!("Unexpected fixture request: {request}");
            };
            write!(
                stream,
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            )
            .unwrap();
        }
        requests
    });

    (format!("http://{address}"), stop, server)
}

#[test]
fn prerelease_eligibility_follows_choice_and_installed_version() {
    let (base, stop, server) = github_release_fixture();
    let fixture = Fixture::new();
    let updates = Updates::default();
    let repository = format!("{base}/owner/repository");
    let check = |choice| {
        updates.check_with(choice, |prerelease| {
            Ok(fixture.manager_with_source(github_source(&repository, prerelease)))
        })
    };
    let stable = check(None).unwrap();
    let opted_in = check(Some(true)).unwrap();
    let newer_stable = updates
        .check_with(Some(true), |prerelease| {
            Ok(fixture.manager_with_source(github_source(
                &format!("{base}/owner/newer-stable"),
                prerelease,
            )))
        })
        .unwrap();
    let manifest = fixture.root.join("current").join("sq.version");
    let set_version = |version: &str| {
        fs::write(
            &manifest,
            format!("<package><metadata><id>Goldfinch</id><version>{version}</version><mainExe>Goldfinch.exe</mainExe><channel>win</channel></metadata></package>"),
        )
        .unwrap();
    };
    set_version("0.3.1-beta.1");
    let preview_install = check(None).unwrap();
    let opted_out = check(Some(false)).unwrap();
    set_version("0.3.0-beta.1");
    let stable_target = check(Some(false)).unwrap();
    set_version("0.3.0");
    let stable_install = check(None).unwrap();
    stop.send(()).unwrap();
    server.join().unwrap();

    assert!(
        matches!(stable, CheckResult::Available { version, notes } if version == "0.3.0" && notes == "Notes for 0.3.0")
    );
    assert!(
        matches!(opted_in, CheckResult::Available { version, notes } if version == "0.4.0-beta.1" && notes == "Notes for 0.4.0-beta.1")
    );
    assert!(matches!(newer_stable, CheckResult::Available { version, .. } if version == "0.5.0"));
    assert!(
        matches!(preview_install, CheckResult::Available { version, .. } if version == "0.4.0-beta.1")
    );
    assert!(matches!(opted_out, CheckResult::NoUpdate));
    assert!(matches!(stable_target, CheckResult::Available { version, .. } if version == "0.3.0"));
    assert!(matches!(stable_install, CheckResult::NoUpdate));
}

#[test]
fn github_source_resolves_assets_across_releases_and_falls_back_to_full() {
    use std::os::windows::process::CommandExt as _;
    use windows_sys::Win32::System::Threading::CREATE_NO_WINDOW;

    let (base, stop, server) = github_release_fixture();
    let fixture = Fixture::new();
    let packages = fixture.root.join("packages");
    fs::create_dir(&packages).unwrap();
    fs::write(
        fixture.root.join("source").join("Goldfinch.nuspec"),
        "<package><metadata><id>Goldfinch</id><version>0.1.0</version><mainExe>Goldfinch.exe</mainExe><channel>win</channel></metadata></package>",
    )
    .unwrap();
    let tar = PathBuf::from(std::env::var_os("SystemRoot").unwrap()).join("System32\\tar.exe");
    let result = std::process::Command::new(tar)
        .creation_flags(CREATE_NO_WINDOW)
        .args(["--format=zip", "-cf"])
        .arg(packages.join("Goldfinch-0.1.0-full.nupkg"))
        .arg("-C")
        .arg(fixture.root.join("source"))
        .arg("Goldfinch.nuspec")
        .status()
        .unwrap();
    assert!(result.success(), "Cannot create local base package");

    let source = github_source(
        &format!("{base}/owner/repository"),
        ReleaseEligibility::IncludePrereleases,
    );
    let manager = fixture.manager_with_source(source.clone());
    let UpdateCheck::UpdateAvailable(update) = manager.check_for_updates().unwrap() else {
        panic!("Expected an update from the GitHub fixture");
    };
    assert!(update.BaseRelease.is_some());
    assert_eq!(
        update
            .DeltasToTarget
            .iter()
            .map(|asset| asset.Version.as_str())
            .collect::<Vec<_>>(),
        ["0.3.0", "0.4.0-beta.1"]
    );
    let mut old_full = update.TargetFullRelease.clone();
    old_full.FileName = "Goldfinch-0.3.0-full.nupkg".to_owned();
    let downloaded_old = fixture.root.join("old.nupkg");
    source
        .download_release_entry(&old_full, &downloaded_old, None)
        .unwrap();
    assert_eq!(fs::read(downloaded_old).unwrap(), b"full 0.3.0");

    manager.download_updates(&update, None).unwrap();
    assert_eq!(
        fs::read(packages.join("Goldfinch-0.4.0-beta.1-full.nupkg")).unwrap(),
        b"full 0.4.0-beta.1"
    );
    stop.send(()).unwrap();
    let requests = server.join().unwrap();
    for path in [
        "/stable-full",
        "/stable-delta",
        "/preview-delta",
        "/preview-full",
    ] {
        assert!(
            requests
                .iter()
                .any(|request| request.starts_with(&format!("GET {path} "))),
            "Expected an asset request for {path}"
        );
    }
}

fn downloaded(root: &Path) -> PathBuf {
    root.join("packages").join("Goldfinch-0.1.1-full.nupkg")
}

pub(crate) fn prepared_update_fixture() -> (Fixture, PreparedUpdate) {
    let fixture = Fixture::new();
    let contents = b"synthetic update bytes";
    fs::write(fixture.feed(contents), contents).unwrap();
    let updates = Updates::default();
    updates.check_with(None, |_| Ok(fixture.manager())).unwrap();
    updates.download().unwrap();
    (fixture, updates.prepare_install().unwrap())
}

#[test]
fn checking_and_downloading_are_separate_user_actions() {
    let fixture = Fixture::new();
    let contents = b"synthetic update bytes";
    fs::write(fixture.feed(contents), contents).unwrap();
    let updates = Updates::default();
    assert!(updates.download().is_err());
    assert!(updates.prepare_install().is_err());
    assert!(matches!(
        updates.check_with(None, |_| Ok(fixture.manager())).unwrap(),
        CheckResult::Available { version, notes } if version == "0.1.1" && notes == "- Update notes"
    ));
    assert!(!downloaded(&fixture.root).exists());
    assert!(updates.prepare_install().is_err());
    updates.download().unwrap();
    assert_eq!(fs::read(downloaded(&fixture.root)).unwrap(), contents);
    assert!(updates.prepare_install().is_ok());
}

#[test]
fn failed_download_can_be_retried_and_empty_feed_is_not_up_to_date() {
    let fixture = Fixture::new();
    let contents = b"correct update";
    let asset = fixture.feed(contents);
    fs::write(&asset, b"wrong content!").unwrap();
    let updates = Updates::default();
    updates.check_with(None, |_| Ok(fixture.manager())).unwrap();
    assert!(updates.download().is_err());
    assert!(updates.prepare_install().is_err());
    fs::write(asset, contents).unwrap();
    updates.download().unwrap();
    assert!(updates.prepare_install().is_ok());
    fs::write(
        fixture.root.join("source").join("releases.win.json"),
        r#"{"Assets":[]}"#,
    )
    .unwrap();
    assert!(updates.check_with(None, |_| Ok(fixture.manager())).is_err());
    assert!(updates.prepare_install().is_err());
}

#[test]
fn current_release_reports_no_update() {
    let fixture = Fixture::new();
    fs::write(
        fixture.root.join("source").join("releases.win.json"),
        r#"{"Assets":[{"PackageId":"Goldfinch","Version":"0.1.0","Type":"Full","FileName":"Goldfinch-0.1.0-full.nupkg"}]}"#,
    )
    .unwrap();
    let updates = Updates::default();
    assert!(matches!(
        updates.check_with(None, |_| Ok(fixture.manager())).unwrap(),
        CheckResult::NoUpdate
    ));
    assert!(updates.download().is_err());
}

#[test]
fn missing_release_notes_are_empty() {
    let fixture = Fixture::new();
    fs::write(
        fixture.root.join("source").join("releases.win.json"),
        r#"{"Assets":[{"PackageId":"Goldfinch","Version":"0.1.1","Type":"Full","FileName":"Goldfinch-0.1.1-full.nupkg"}]}"#,
    )
    .unwrap();
    let updates = Updates::default();
    assert!(matches!(
        updates.check_with(None, |_| Ok(fixture.manager())).unwrap(),
        CheckResult::Available { version, notes } if version == "0.1.1" && notes.is_empty()
    ));
}
