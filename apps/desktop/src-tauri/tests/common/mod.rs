#![allow(
    dead_code,
    reason = "Each integration test uses a subset of the shared helpers"
)]

use std::{fs, path::Path, path::PathBuf, process::Command};

pub fn block_backend_network(script: &str) -> String {
    format!(
        r#"const denyNetwork = () => {{ throw new Error("Fixture blocked backend network access"); }};
globalThis.fetch = Object.assign(denyNetwork, {{ preconnect: denyNetwork }});
{script}"#
    )
}

pub fn guard_payload(package: &Path) {
    let backend = package.join("app").join("backend").join("main.js");
    let script = fs::read_to_string(&backend).unwrap();
    fs::write(&backend, block_backend_network(&script)).unwrap();
    compile_payload(package);
}

pub fn prepare_payload(root: &Path) -> String {
    let output = Command::new("bun")
        .args(["-p", "process.execPath"])
        .output()
        .unwrap();
    assert!(output.status.success());
    let bun = PathBuf::from(String::from_utf8(output.stdout).unwrap().trim());
    let output = Command::new(&bun).arg("--version").output().unwrap();
    assert!(output.status.success());
    let version = String::from_utf8(output.stdout).unwrap().trim().to_owned();
    let package = root.join("package");
    fs::create_dir_all(package.join("runtime")).unwrap();
    fs::create_dir_all(package.join("node_modules")).unwrap();
    fs::create_dir_all(package.join("app").join("backend")).unwrap();
    fs::create_dir_all(package.join("app").join("frontend")).unwrap();
    fs::copy(bun, package.join("runtime").join("bun.exe")).unwrap();
    fs::write(
        package.join("app").join("frontend").join("index.html"),
        "Goldfinch",
    )
    .unwrap();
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
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    prepare_pi_assets(&package);
    compile_payload(&package);
    version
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
        .unwrap();
    let dependencies = pi.parent().unwrap().parent().unwrap();
    let backend = package.join("pi");
    fs::create_dir(&backend).unwrap();
    fs::create_dir(backend.join("theme")).unwrap();
    fs::create_dir(package.join("photon")).unwrap();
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
        fs::copy(source, target).unwrap();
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
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
}

pub fn compile_payload(package: &Path) {
    let bun = package.join("runtime").join("bun.exe");
    let output = Command::new(&bun)
        .args(["--no-install", "build", "--compile"])
        .arg(format!("--compile-executable-path={}", bun.display()))
        .arg("--compile-exec-argv=--no-install")
        .arg(package.join("app").join("backend").join("main.js"))
        .arg("--outfile")
        .arg(package.join("backend.exe"))
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
}
