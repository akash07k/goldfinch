use super::*;
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Write},
    net::TcpListener,
    path::{Path, PathBuf},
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

impl Fixture {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!(
            "goldfinch-update-test-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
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
fn public_github_update_check_does_not_send_credentials() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let address = listener.local_addr().unwrap();
    let server = thread::spawn(move || {
        let deadline = Instant::now() + Duration::from_secs(5);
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
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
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
    let source = github_source(&format!("http://{address}/owner/repository"));
    let updates = Updates::default();
    let result = updates.check_with(|| Ok(fixture.manager_with_source(source)));
    let request = server.join().unwrap();
    let Err(message) = result else {
        panic!("An empty fixture feed must not report a successful update check");
    };
    assert!(message.contains("No usable update feed"));
    assert!(!request.to_ascii_lowercase().contains("\r\nauthorization:"));
}

fn downloaded(root: &Path) -> PathBuf {
    root.join("packages").join("Goldfinch-0.1.1-full.nupkg")
}

pub(crate) fn prepared_update_fixture() -> (Fixture, PreparedUpdate) {
    let fixture = Fixture::new();
    let contents = b"synthetic update bytes";
    fs::write(fixture.feed(contents), contents).unwrap();
    let updates = Updates::default();
    updates.check_with(|| Ok(fixture.manager())).unwrap();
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
        updates.check_with(|| Ok(fixture.manager())).unwrap(),
        CheckResult::Available { version } if version == "0.1.1"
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
    updates.check_with(|| Ok(fixture.manager())).unwrap();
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
    assert!(updates.check_with(|| Ok(fixture.manager())).is_err());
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
        updates.check_with(|| Ok(fixture.manager())).unwrap(),
        CheckResult::NoUpdate
    ));
    assert!(updates.download().is_err());
}
