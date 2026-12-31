//! Integration tests for the embedded frontend bridge.
#![cfg(windows)]

use std::{
    fs,
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::{Duration, Instant},
};

use app_lib::{
    bootstrap::{self, Bootstrap},
    desktop_startup::allow_navigation,
    frontend,
    session_owner::try_acquire,
    startup_state::StartupPhase,
};
use deadlines::{CHILD_LIMIT, ExitOnPanic, POSITIVE_WAIT};
use tauri::{Manager, WebviewWindowBuilder, utils::config::AppDirectoriesOverride};

#[path = "common/cleanup.rs"]
mod cleanup;
mod common;
#[path = "common/deadlines.rs"]
mod deadlines;
#[path = "common/isolated.rs"]
mod isolated;

const ROOT: &str = "GOLDFINCH_EMBEDDED_BRIDGE_TEST_ROOT";

const EMBEDDED_PROOF_SCRIPT: &str = r##"(async () => {
                                    try {
                                        for (let i = 0; i < 1500 && !window.__TAURI__?.core; i++)
                                            await new Promise(resolve => setTimeout(resolve, 20));
                                        const root = document.getElementById("root");
                                        for (let i = 0; i < 1500 && !root?.childElementCount; i++)
                                            await new Promise(resolve => setTimeout(resolve, 20));
                                        if (!root?.childElementCount) throw new Error("The frontend did not render");
                                        const invoke = window.__TAURI__.core.invoke;
                                        await invoke("plugin:desktop|action", { action: "probe" });
                                        const foreign = new Promise((resolve, reject) => {
                                            const timer = setTimeout(() => reject(new Error("Foreign-origin probe timed out")), 30000);
                                            window.addEventListener("message", event => {
                                                if (event.data?.fixture !== "foreign") return;
                                                clearTimeout(timer);
                                                resolve(event.data.result);
                                            }, { once: true });
                                        });
                                        const frame = document.createElement("iframe");
                                        const content = `<script>
                                            (async () => {
                                                const invoke = window.__TAURI__?.core.invoke;
                                                const result = invoke
                                                    ? await invoke("plugin:desktop|action", { action: "probe" }).then(() => "allowed", () => "rejected")
                                                    : "unavailable";
                                                parent.postMessage({ fixture: "foreign", result }, "*");
                                            })();
                                        <\/script>`;
                                        frame.src = `data:text/html,${encodeURIComponent(content)}`;
                                        document.body.append(frame);
                                        if (await foreign === "allowed") throw new Error("Foreign origin reached native actions");
                                        const denied = await invoke("bootstrap_snapshot").then(
                                            () => false,
                                            error => String(error).includes("startup document is no longer active")
                                        );
                                        if (!denied) throw new Error("Bootstrap command was not rejected by the document guard");
                                        const endpoint = new URLSearchParams(location.search).get("backend");
                                        const response = await fetch(`${endpoint}/api/settings/debug`, {
                                            method: "POST",
                                            headers: { "content-type": "application/json" },
                                            body: JSON.stringify({ debug: true }),
                                        });
                                        if (!response.ok) throw new Error(`HTTP ${response.status}`);
                                        await new Promise((resolve, reject) => {
                                            const source = new EventSource(`${endpoint}/api/events`);
                                            const timer = setTimeout(() => {
                                                source.close();
                                                reject(new Error("Event stream timed out"));
                                            }, 30000);
                                            source.addEventListener("foundation-state", () => {
                                                clearTimeout(timer);
                                                source.close();
                                                resolve();
                                            });
                                            source.addEventListener("error", () => {
                                                clearTimeout(timer);
                                                source.close();
                                                reject(new Error("Event stream failed"));
                                            });
                                        });
                                        async function waitFor(condition, message) {
                                            for (let i = 0; i < 1500; i++) {
                                                if (condition()) return;
                                                await new Promise(resolve => setTimeout(resolve, 20));
                                            }
                                            throw new Error(message);
                                        }
                                        const button = label => [...document.querySelectorAll("button")]
                                            .find(item => item.textContent === label);
                                        const enabled = item => item && !item.disabled
                                            && item.getAttribute("aria-disabled") !== "true";
                                        const disclosure = document.getElementById("main-menu-disclosure");
                                        await waitFor(() => enabled(disclosure), "Main menu is unavailable");
                                        if (disclosure.getAttribute("aria-expanded") === "false") disclosure.click();
                                        await waitFor(() => disclosure.getAttribute("aria-expanded") === "true",
                                            "Main menu did not expand");
                                        const tools = () => [...document.querySelectorAll('[role="menubar"] button')]
                                            .find(item => item.textContent === "Tools");
                                        await waitFor(() => enabled(tools()), "Tools menu is unavailable");
                                        tools().click();
                                        const settings = () => [...document.querySelectorAll('[role="menuitem"]')]
                                            .find(item => item.textContent === "Settings (S)");
                                        await waitFor(() => enabled(settings()), "Settings action is unavailable");
                                        settings().click();
                                        await waitFor(() => enabled(button("Open logs")), "Desktop actions are unavailable");
                                        const checkbox = document.querySelector("#settings-debug");
                                        const save = button("Save logging");
                                        if (!checkbox || !save) throw new Error("Logging settings are missing");
                                        const saved = () => [...document.querySelectorAll(
                                            '[data-slot="toast-viewport"][aria-live="polite"] [data-slot="toast-title"]'
                                        )].some(item => item.textContent === "Settings saved.");
                                        await waitFor(() => document.visibilityState === "visible" && document.hasFocus(),
                                            "The fixture window did not become foreground");
                                        await waitFor(() => !checkbox.disabled, "Settings did not become available");
                                        for (let i = 0; i < 2; i++) {
                                            checkbox.click();
                                            await waitFor(() => enabled(save) && !saved(), "Save did not become available");
                                            save.click();
                                            await waitFor(saved, "Saving did not expose a success Toast");
                                            const close = document.querySelector('[data-slot="toast-close"]');
                                            if (!close) throw new Error("The success Toast has no close control");
                                            close.click();
                                            await waitFor(() => !saved(), "The success Toast did not close");
                                        }
                                        let latest;
                                        for (let i = 0; i < 1500; i++) {
                                            latest = await invoke("plugin:desktop|feedback_latest");
                                            if (latest?.message === "Settings saved.") break;
                                            await new Promise(resolve => setTimeout(resolve, 20));
                                        }
                                        if (latest?.message !== "Settings saved.")
                                            throw new Error("The frontend toast was not recorded in native history");
                                        const request = crypto.randomUUID();
                                        const shared = new Promise((resolve, reject) => {
                                            const timer = setTimeout(() => {
                                                window.chrome.webview.removeEventListener("sharedbufferreceived", listener);
                                                reject(new Error("Shared sequence timed out"));
                                            }, 30000);
                                            function listener(event) {
                                                if (event.additionalData?.request !== request) return;
                                                clearTimeout(timer);
                                                window.chrome.webview.removeEventListener("sharedbufferreceived", listener);
                                                resolve({ buffer: event.getBuffer(), document: event.additionalData.document });
                                            }
                                            window.chrome.webview.addEventListener("sharedbufferreceived", listener);
                                        });
                                        const [sequence] = await Promise.all([
                                            shared,
                                            invoke("plugin:desktop|feedback_share_sequence", { request }),
                                        ]);
                                        if (!(sequence.buffer instanceof ArrayBuffer) || sequence.buffer.byteLength !== 8)
                                            throw new Error("Invalid shared sequence buffer");
                                        const counter = new BigUint64Array(sequence.buffer);
                                        const older = Atomics.add(counter, 0, 1n) + 1n;
                                        const newer = Atomics.add(counter, 0, 1n) + 1n;
                                        await invoke("plugin:desktop|feedback_remember_ordered", {
                                            document: sequence.document, sequence: String(newer),
                                            message: "Newer fixture announcement", details: null,
                                        });
                                        await invoke("plugin:desktop|feedback_remember_ordered", {
                                            document: sequence.document, sequence: String(older),
                                            message: "Older fixture announcement", details: null,
                                        });
                                        latest = await invoke("plugin:desktop|feedback_latest");
                                        if (latest?.message !== "Newer fixture announcement")
                                            throw new Error("An older WebView write replaced newer history");
                                        location.hash = "embedded-proof-ok";
                                    } catch (error) {
                                        location.hash = `proof-failed:${encodeURIComponent(String(error))}`;
                                    }
                                })();"##;

#[test]
#[ignore = "requires a Tauri context built with the staged frontend assets"]
fn embedded_frontend_connects_and_recovers() {
    if let Some(root) = std::env::var_os(ROOT) {
        let root = PathBuf::from(root);
        let owner = format!("Local\\goldfinch-embedded-test-{}", std::process::id());
        let _owner = try_acquire(&owner).unwrap().unwrap();
        let (context, config) = embedded_context(&root);
        tauri::Builder::default()
            .any_thread()
            .manage(Bootstrap::new(owner))
            .plugin(frontend::plugin())
            .invoke_handler(tauri::generate_handler![
                bootstrap::bootstrap_initialize,
                bootstrap::bootstrap_snapshot,
                bootstrap::bootstrap_open_frontend,
                bootstrap::bootstrap_retry,
                bootstrap::bootstrap_quit,
                bootstrap::bootstrap_draft_quit_reply,
                bootstrap::bootstrap_cancel_quit,
                bootstrap::bootstrap_open_logs,
                bootstrap::bootstrap_open_settings,
            ])
            .setup(move |app| {
                let handle = app.handle().clone();
                let navigation_handle = handle.clone();
                let block_frontend = Arc::new(AtomicBool::new(true));
                let blocked_frontend = Arc::clone(&block_frontend);
                let frontend_attempted = Arc::new(AtomicBool::new(false));
                let attempted = Arc::clone(&frontend_attempted);
                let block_bootstrap = Arc::new(AtomicBool::new(false));
                let blocked_bootstrap = Arc::clone(&block_bootstrap);
                let window = WebviewWindowBuilder::from_config(app, &config)?
                    .on_navigation(move |url| {
                        if url.path() == "/index.html" && blocked_frontend.load(Ordering::SeqCst) {
                            attempted.store(true, Ordering::SeqCst);
                            return false;
                        }
                        if url.path() == "/bootstrap.html"
                            && blocked_bootstrap.load(Ordering::SeqCst)
                        {
                            return false;
                        }
                        allow_navigation(&navigation_handle, url)
                    })
                    .build()?;
                thread::spawn(move || {
                    let _exit = ExitOnPanic;
                    let deadline = Instant::now() + POSITIVE_WAIT * 2;
                    let snapshot = || handle.state::<Bootstrap>().snapshot().unwrap();
                    let wait = |description: &str, condition: &dyn Fn() -> bool| {
                        wait_for(&window, deadline, description, condition);
                    };
                    prepare_embedded_recovery(
                        &root,
                        &handle,
                        &window,
                        &frontend_attempted,
                        &block_frontend,
                        &wait,
                    );
                    let mut previous = None;
                    for attempt in 0..2 {
                        wait("the embedded frontend", &|| {
                            let state = snapshot();
                            state.phase == StartupPhase::Ready
                                && state.endpoint != previous
                                && window.url().is_ok_and(|url| url.path() == "/index.html")
                        });
                        previous = snapshot().endpoint;
                        verify_embedded_proof(&window, &wait);
                        if attempt == 0 {
                            block_bootstrap.store(true, Ordering::SeqCst);
                        }
                        fs::write(root.join("stop-backend"), b"stop").unwrap();
                        if attempt == 0 {
                            wait("backend failure with blocked recovery", &|| {
                                let state = snapshot();
                                state.phase == StartupPhase::Error && state.retry_allowed
                            });
                            check_failed_frontend_diagnostics(
                                &root,
                                &window,
                                &block_bootstrap,
                                &wait,
                            );
                        }
                        wait_for_bootstrap_recovery(&handle, &window, &wait);
                        if previous.is_some() && !root.join("retried").exists() {
                            fs::write(root.join("retried"), b"yes").unwrap();
                            bootstrap::retry(handle.clone(), handle.state()).unwrap();
                        }
                    }
                    fs::write(root.join("finished"), b"yes").unwrap();
                    handle.exit(0);
                });
                Ok(())
            })
            .run(context)
            .unwrap();
        return;
    }

    run_embedded_bridge_fixture();
}

fn embedded_context(
    root: &Path,
) -> (
    tauri::Context<tauri::Wry>,
    tauri::utils::config::WindowConfig,
) {
    let mut context: tauri::Context<tauri::Wry> = tauri::generate_context!();
    assert!(
        context
            .assets()
            .iter()
            .any(|(path, _)| path == "/index.html"),
        "staged frontend must be embedded: {:?}, config: {:?}",
        context
            .assets()
            .iter()
            .map(|(path, _)| path)
            .collect::<Vec<_>>(),
        context.config().build
    );
    context.config_mut().app.app_directories_override =
        Some(AppDirectoriesOverride::Root(root.join("tauri")));
    let config = &mut context.config_mut().app.windows[0];
    config.visible = false;
    config.focus = false;
    config.create = false;
    config.data_directory = Some(root.join("webview"));
    let config = config.clone();
    (context, config)
}

fn verify_embedded_proof(window: &tauri::WebviewWindow, wait: &impl Fn(&str, &dyn Fn() -> bool)) {
    window
        .eval(EMBEDDED_PROOF_SCRIPT)
        .expect("run embedded frontend proof");
    wait("embedded native commands, HTTP and event stream", &|| {
        window
            .url()
            .is_ok_and(|url| url.fragment() == Some("embedded-proof-ok"))
    });
}

fn wait_for_bootstrap_recovery(
    handle: &tauri::AppHandle,
    window: &tauri::WebviewWindow,
    wait: &impl Fn(&str, &dyn Fn() -> bool),
) {
    wait("bootstrap recovery after backend exit", &|| {
        let state = handle
            .state::<Bootstrap>()
            .snapshot()
            .expect("read bootstrap state");
        state.phase == StartupPhase::Error
            && state.retry_allowed
            && window
                .url()
                .is_ok_and(|url| url.path() == "/bootstrap.html")
    });
}

fn wait_for(
    window: &tauri::WebviewWindow,
    deadline: Instant,
    description: &str,
    condition: &dyn Fn() -> bool,
) {
    while !condition() {
        if let Ok(url) = window.url()
            && let Some(reason) = url
                .fragment()
                .filter(|fragment| fragment.starts_with("proof-failed:"))
        {
            panic!("Embedded frontend fixture failed: {reason}");
        }
        assert!(
            Instant::now() < deadline,
            "Timed out waiting for {description}"
        );
        thread::sleep(Duration::from_millis(20));
    }
}

fn prepare_embedded_recovery(
    root: &Path,
    handle: &tauri::AppHandle,
    window: &tauri::WebviewWindow,
    frontend_attempted: &AtomicBool,
    block_frontend: &AtomicBool,
    wait: &impl Fn(&str, &dyn Fn() -> bool),
) {
    let snapshot = || {
        handle
            .state::<Bootstrap>()
            .snapshot()
            .expect("read bootstrap state")
    };
    wait("blocked initial navigation", &|| {
        snapshot().phase == StartupPhase::Ready && frontend_attempted.load(Ordering::SeqCst)
    });
    frontend::allow_origin(handle, "http://tauri.localhost").expect("allow frontend origin");
    window
        .eval(
            r#"window.__TAURI__.core.invoke("plugin:desktop|action", { action: "probe" }).then(
            () => location.hash = "proof-failed:bootstrap-authorized",
            error => location.hash = String(error).includes("frontend document is no longer active")
                ? "bootstrap-denied"
                : `proof-failed:${encodeURIComponent(String(error))}`,
        );"#,
        )
        .expect("probe bootstrap command isolation");
    wait("native command denial on bootstrap", &|| {
        window
            .url()
            .is_ok_and(|url| url.fragment() == Some("bootstrap-denied"))
    });
    fs::write(root.join("stop-backend"), b"stop").expect("signal backend stop");
    wait("bootstrap error after blocked navigation", &|| {
        let state = snapshot();
        state.phase == StartupPhase::Error && state.retry_allowed
    });
    window
        .eval(
            r#"const observeFailure = setInterval(() => {
            const heading = document.getElementById("heading");
            const retry = document.getElementById("retry");
            if (heading?.textContent === "Goldfinch needs attention" && !retry.disabled) {
                clearInterval(observeFailure);
                location.hash = "error-seen";
            }
        }, 20);"#,
        )
        .expect("observe bootstrap failure");
    wait("bootstrap failure surface", &|| {
        window
            .url()
            .is_ok_and(|url| url.fragment() == Some("error-seen"))
    });
    block_frontend.store(false, Ordering::SeqCst);
    window.show().expect("show embedded test window");
    window.set_focus().expect("focus embedded test window");
    bootstrap::retry(handle.clone(), handle.state()).expect("retry embedded frontend");
}

fn check_failed_frontend_diagnostics(
    root: &Path,
    window: &tauri::WebviewWindow,
    block_bootstrap: &AtomicBool,
    wait: &impl Fn(&str, &dyn Fn() -> bool),
) {
    window.eval(
        r#"window.__TAURI__.core.invoke("plugin:desktop|action", {
            action: "uncaught-error",
            diagnostic: { classification: "type-error", location: "unknown", unexpected: "fixture invalid detail" }
        }).then(
            () => location.hash = "proof-failed:invalid-diagnostic-accepted",
            () => location.hash = "invalid-diagnostic-rejected",
        );"#,
    ).expect("submit invalid frontend diagnostic");
    wait("native diagnostic validation", &|| {
        window
            .url()
            .is_ok_and(|url| url.fragment() == Some("invalid-diagnostic-rejected"))
    });
    window
        .eval(
            r#"window.dispatchEvent(new ErrorEvent("error", {
            error: new TypeError("fixture diagnostic detail"),
            filename: `${location.origin}/assets/fixture-file.js?detail=value`,
            lineno: 123,
        }));"#,
        )
        .expect("trigger frontend diagnostic");
    let log = || {
        fs::read_dir(root.join("package").join("data").join("logs"))
            .ok()
            .and_then(|mut entries| entries.next())
            .and_then(Result::ok)
            .and_then(|entry| fs::read_to_string(entry.path().join("native.log")).ok())
            .unwrap_or_default()
    };
    wait("frontend diagnostics after backend exit", &|| {
        let content = log();
        content.contains("Frontend: uncaught error; classification=type-error; location=app-bundle")
            && content.contains("fixture diagnostic detail")
            && content.contains("fixture-file.js?detail=value")
            && content.contains("line=123")
            && content.contains("stack=TypeError: fixture diagnostic detail")
    });
    assert!(
        !log().contains("fixture invalid detail"),
        "invalid frontend diagnostic was logged"
    );
    block_bootstrap.store(false, Ordering::SeqCst);
    window
        .navigate(
            "http://tauri.localhost/bootstrap.html"
                .parse()
                .expect("valid bootstrap URL"),
        )
        .expect("navigate back to bootstrap");
}

fn run_embedded_bridge_fixture() {
    let root = isolated::root("goldfinch-embedded-bridge-test");
    let version = common::prepare_payload(&root);
    let package = root.join("package");
    let backend = package.join("app").join("backend").join("main.js");
    let script = fs::read_to_string(&backend).expect("read test backend");
    fs::write(
        &backend,
        common::block_backend_network(&format!(
            r#"import {{ existsSync as testExists, unlinkSync as testUnlink }} from "node:fs";
const testSignal = `${{process.env.GOLDFINCH_EMBEDDED_BRIDGE_TEST_ROOT}}/stop-backend`;
setInterval(() => {{
  if (testExists(testSignal)) {{ testUnlink(testSignal); process.exit(1); }}
}}, 20).unref();
{script}"#
        )),
    )
    .expect("write interruptible test backend");
    common::compile_payload(&package);
    fs::write(package.join("portable"), "").expect("mark test package portable");
    fs::write(
        package.join("app").join("manifest.json"),
        format!(
            r#"{{"formatVersion":1,"nativeApiVersion":1,"appVersion":"test","bunVersion":"{version}"}}"#
        ),
    )
    .expect("write test manifest");
    let executable = package.join("embedded-test.exe");
    fs::copy(
        std::env::current_exe().expect("locate current test executable"),
        &executable,
    )
    .expect("copy embedded bridge test executable");
    let environment = isolated::environment(&root);
    let (status, output) = isolated::run_ignored_with_env(
        &root,
        &executable,
        ROOT,
        "embedded_frontend_connects_and_recovers",
        CHILD_LIMIT,
        &environment,
    );
    let finished = root.join("finished").is_file();
    assert!(
        status.is_some_and(|status| status.success()) && finished,
        "{output}"
    );
    cleanup::cleanup(&root, &output);
}
