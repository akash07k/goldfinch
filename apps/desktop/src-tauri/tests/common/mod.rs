#![allow(
    dead_code,
    reason = "Each integration test uses a subset of the shared helpers"
)]

use std::{fs, path::Path, path::PathBuf, process::Command};

pub(crate) fn block_backend_network(script: &str) -> String {
    format!(
        r#"const denyNetwork = () => {{ throw new Error("Fixture blocked backend network access"); }};
globalThis.fetch = Object.assign(denyNetwork, {{ preconnect: denyNetwork }});
{script}"#
    )
}

pub(crate) fn guard_payload(package: &Path) {
    let backend = package.join("app").join("backend").join("main.js");
    let script = fs::read_to_string(&backend).expect("read test backend script");
    fs::write(&backend, block_backend_network(&script)).expect("write guarded backend script");
    compile_payload(package);
}

pub(crate) fn prepare_payload(root: &Path) -> String {
    let output = Command::new("bun")
        .args(["-p", "process.execPath"])
        .output()
        .expect("locate Bun executable");
    assert!(
        output.status.success(),
        "Bun did not report its executable path"
    );
    let bun = PathBuf::from(
        String::from_utf8(output.stdout)
            .expect("Bun path is UTF-8")
            .trim(),
    );
    let output = Command::new(&bun)
        .arg("--version")
        .output()
        .expect("query Bun version");
    assert!(output.status.success(), "Bun did not report its version");
    let version = String::from_utf8(output.stdout)
        .expect("Bun version is UTF-8")
        .trim()
        .to_owned();
    let package = root.join("package");
    fs::create_dir_all(package.join("runtime")).expect("create test runtime directory");
    fs::create_dir_all(package.join("node_modules")).expect("create test dependency directory");
    fs::create_dir_all(package.join("app").join("backend")).expect("create test backend directory");
    fs::create_dir_all(package.join("app").join("frontend"))
        .expect("create test frontend directory");
    fs::copy(bun, package.join("runtime").join("bun.exe")).expect("copy Bun into test runtime");
    fs::write(
        package.join("app").join("frontend").join("index.html"),
        "Goldfinch",
    )
    .expect("write test frontend");
    let backend = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("..")
        .join("backend")
        .join("src")
        .join("main.ts");
    let output = Command::new(package.join("runtime").join("bun.exe"))
        .args(["--no-install", "build", "--target=bun"])
        .arg(backend)
        .arg("--outfile")
        .arg(package.join("app").join("backend").join("main.js"))
        .output()
        .expect("build test backend");
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    prepare_pi_assets(&package);
    version
}

pub(crate) fn clone_payload(template: &Path, root: &Path) {
    fn copy(source: &Path, target: &Path) {
        fs::create_dir_all(target).expect("create cloned test payload directory");
        for entry in fs::read_dir(source).expect("read test payload directory") {
            let entry = entry.expect("read test payload entry");
            let source = entry.path();
            let target = target.join(entry.file_name());
            if entry
                .file_type()
                .expect("read test payload entry type")
                .is_dir()
            {
                copy(&source, &target);
            } else {
                fs::create_dir_all(target.parent().expect("test payload parent"))
                    .expect("create test payload entry parent");
                let link = source.file_name().is_some_and(|name| name == "bun.exe")
                    || source.file_name().is_some_and(|name| name == "backend.exe");
                let copied = if link {
                    fs::hard_link(&source, &target)
                        .or_else(|_| fs::copy(&source, &target).map(|_| ()))
                } else {
                    fs::copy(&source, &target).map(|_| ())
                };
                copied.unwrap_or_else(|error| {
                    panic!("Cannot clone {}: {error}", source.display());
                });
            }
        }
    }

    copy(&template.join("package"), &root.join("package"));
}

fn prepare_pi_assets(package: &Path) {
    let pi = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("..")
        .join("backend")
        .join("node_modules")
        .join("@earendil-works")
        .join("pi-coding-agent")
        .canonicalize()
        .expect("resolve test pi-coding-agent package");
    let dependencies = pi
        .parent()
        .and_then(Path::parent)
        .expect("pi-coding-agent package has a dependency root");
    let backend = package.join("pi");
    fs::create_dir(&backend).expect("create test pi directory");
    fs::create_dir(backend.join("theme")).expect("create test theme directory");
    fs::create_dir(package.join("photon")).expect("create test photon directory");
    for (source, target) in [
        (pi.join("package.json"), backend.join("package.json")),
        (
            pi.join("dist")
                .join("modes")
                .join("interactive")
                .join("theme")
                .join("dark.json"),
            backend.join("theme").join("dark.json"),
        ),
        (
            pi.join("dist")
                .join("modes")
                .join("interactive")
                .join("theme")
                .join("light.json"),
            backend.join("theme").join("light.json"),
        ),
        (
            dependencies
                .join("@silvia-odwyer")
                .join("photon-node")
                .join("photon_rs_bg.wasm"),
            package.join("photon").join("photon_rs_bg.wasm"),
        ),
    ] {
        fs::copy(source, target).expect("copy test pi asset");
    }
    let output = Command::new(package.join("runtime").join("bun.exe"))
        .args(["--no-install", "build", "--target=bun"])
        .arg(
            pi.join("dist")
                .join("extensions")
                .join("llama")
                .join("provider.js"),
        )
        .arg("--outfile")
        .arg(backend.join("llama-provider.js"))
        .output()
        .expect("build test llama provider");
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
}

pub(crate) fn compile_payload(package: &Path) {
    let bun = package.join("runtime").join("bun.exe");
    let output = Command::new(&bun)
        .args(["--no-install", "build", "--compile"])
        .arg(format!("--compile-executable-path={}", bun.display()))
        .arg("--compile-exec-argv=--no-install")
        .arg(package.join("app").join("backend").join("main.js"))
        .arg("--outfile")
        .arg(package.join("backend.exe"))
        .current_dir(package)
        .output()
        .expect("compile test backend executable");
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
}
