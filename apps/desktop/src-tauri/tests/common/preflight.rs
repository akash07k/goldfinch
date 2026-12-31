use super::*;

const ROOT: &str = "GOLDFINCH_PREFLIGHT_QUIT_TEST_ROOT";
const DIAGNOSTIC_ROOT: &str = "GOLDFINCH_PREFLIGHT_DIAGNOSTIC_TEST_ROOT";
const STAGE_PREFIX: &str = "Preflight fixture stage: ";
const ACCEPT_INPUT_SCRIPT: &str = r#"
document.getElementById("request-text").value = "continue";
[...document.querySelectorAll("button")].find(b => b.textContent === "Submit").click();
const accepted = setInterval(() => {
  const editor = document.querySelector("textarea");
  if (!editor || editor.value !== "") return;
  const drafts = Object.keys(localStorage).filter(key => key.startsWith("goldfinch:draft:"));
  if (!drafts.length || drafts.some(key => JSON.parse(localStorage.getItem(key)).draft !== "")) return;
  clearInterval(accepted);
  location.hash = "accepted";
}, 25);
"#;
const STAGES: &[&str] = &[
    "starting desktop",
    "waiting for frontend",
    "opening fixture session",
    "waiting for pending input",
    "requesting quit",
    "waiting for draft confirmation",
    "waiting for preflight confirmation",
    "submitting pending input",
    "waiting for released draft",
    "completing quit",
    "reviewing uncertain send",
    "quitting after review",
    "starting controlled fixture",
    "waiting for controlled fixture",
];

fn report_stage(stage: &'static str) {
    assert!(STAGES.contains(&stage), "unrecognized preflight stage");
    writeln!(std::io::stderr(), "{STAGE_PREFIX}{stage}").expect("write preflight stage");
}

fn failure_context(mode: PreflightOutcome, output: &str) -> String {
    let stage = output
        .lines()
        .filter_map(|line| line.strip_prefix(STAGE_PREFIX))
        .rfind(|stage| STAGES.contains(stage))
        .unwrap_or("not reported");
    format!("Preflight case: {}; last stage: {stage}", mode.name())
}

#[test]
fn pending_preflight_reaches_confirmation_and_settles_on_quit() {
    if let Some(root) = std::env::var_os(ROOT) {
        let root = PathBuf::from(root);
        let worker_root = root.clone();
        report_stage("starting desktop");
        run_test_desktop(&root, "preflight-quit", "PreflightQuit", move |handle| {
            let root = worker_root;
            let deadline = Instant::now() + POSITIVE_WAIT;
            report_stage("waiting for frontend");
            let window = handle.get_webview_window("main").unwrap();
            loop {
                let state = handle.state::<Bootstrap>().snapshot().unwrap();
                if state.phase == StartupPhase::Ready
                    && window.url().is_ok_and(|url| {
                        url.origin().ascii_serialization() == "http://tauri.localhost"
                            && url.path() == "/index.html"
                            && url.query_pairs().any(|(key, value)| {
                                key == "backend"
                                    && Some(value.as_ref()) == state.endpoint.as_deref()
                            })
                    })
                {
                    fs::write(root.join("endpoint"), state.endpoint.unwrap()).unwrap();
                    break;
                }
                assert_ne!(state.phase, StartupPhase::Error, "{:?}", state.message);
                assert!(Instant::now() < deadline, "Frontend did not load");
                thread::sleep(Duration::from_millis(20));
            }
            report_stage("opening fixture session");
            window.eval(preflight_script(&root)).unwrap();
            let endpoint = ready_endpoint(&handle, deadline);
            report_stage("waiting for pending input");
            window
                .eval(
                    r#"
document.querySelector("textarea").dispatchEvent(new KeyboardEvent("keydown", {
  key: "Enter", bubbles: true, cancelable: true
}));
const pending = setInterval(() => {
  if (!document.body.textContent.includes("Hold preflight")) return;
  clearInterval(pending);
  location.hash = "pending";
}, 25);
"#,
                )
                .unwrap();
            let wait_hash = |expected: &str| {
                while !window
                    .url()
                    .is_ok_and(|url| url.fragment() == Some(expected))
                {
                    assert!(
                        Instant::now() < deadline,
                        "Frontend did not reach {expected}"
                    );
                    thread::sleep(Duration::from_millis(20));
                }
            };
            wait_hash("pending");
            wait_for_pending_input(&endpoint);
            report_stage("requesting quit");
            if let Ok(pid) = fs::read_to_string(root.join("switch-pid")) {
                request_switch(window.hwnd().unwrap().0.cast(), pid.parse().unwrap());
            } else {
                dialog::request_external_quit(window.hwnd().unwrap().0.cast());
            }
            report_stage("waiting for draft confirmation");
            confirm_drafts(deadline);
            report_stage("waiting for preflight confirmation");
            let dialog =
                dialog::wait_for_text("Conversations have work or pending messages", deadline);
            if root.join("accept").exists() {
                report_stage("submitting pending input");
                window.eval(ACCEPT_INPUT_SCRIPT).unwrap();
                wait_hash("accepted");
                fs::write(root.join("accepted"), "yes").unwrap();
                answer_dialog(dialog, IDOK);
                return;
            }
            report_stage("waiting for released draft");
            answer_dialog(dialog, IDCANCEL);
            wait_hash("released");
            fs::write(root.join("canceled"), "yes").unwrap();
            report_stage("completing quit");
            bootstrap::request_quit(handle.clone(), handle.state()).unwrap();
            confirm_drafts(deadline);
            dialog::choose(
                "Conversations have work or pending messages",
                IDOK,
                Some(IDCANCEL),
                deadline,
            );
            finish_quit_after_review(&handle, &window, &wait_hash, deadline);
        });
        return;
    }

    run_preflight_cases();
}

fn finish_quit_after_review(
    handle: &AppHandle,
    window: &tauri::WebviewWindow,
    wait_hash: &impl Fn(&str),
    deadline: Instant,
) {
    report_stage("reviewing uncertain send");
    dialog::choose("The previous send needs review", IDOK, None, deadline);
    window
        .eval(
            r#"
let acknowledged = false;
const review = setInterval(() => {
  const editor = document.querySelector("textarea");
  const button = [...document.querySelectorAll("button")]
    .find(item => item.textContent === "I reviewed the conversation");
  if (acknowledged && !button) {
    clearInterval(review);
    location.hash = "reviewed";
    return;
  }
  if (!editor || editor.readOnly || !button || button.disabled) return;
  const drafts = Object.keys(localStorage).filter(key => key.startsWith("goldfinch:draft:"));
  if (editor.value !== "pending draft" ||
      !drafts.some(key => JSON.parse(localStorage.getItem(key)).draft === "pending draft")) {
    clearInterval(review);
    location.hash = "draft-lost";
    return;
  }
  acknowledged = true;
  button.click();
}, 25);
"#,
        )
        .expect("install uncertain-send review script");
    wait_hash("reviewed");
    report_stage("quitting after review");
    bootstrap::request_quit(handle.clone(), handle.state())
        .expect("retry Quit after reviewing the uncertain send");
    confirm_drafts(deadline);
}

fn confirm_drafts(deadline: Instant) {
    dialog::choose(
        "manual recovery after restart: 1",
        IDOK,
        Some(IDCANCEL),
        deadline,
    );
}

fn preflight_script(root: &Path) -> String {
    format!(
        r#"
const originalInvoke = window.__TAURI__.core.invoke;
window.__TAURI__ = {{
  ...window.__TAURI__,
  core: {{
    ...window.__TAURI__.core,
    invoke: (command, ...args) => command === "plugin:desktop|choose_folder"
      ? Promise.resolve({})
      : originalInvoke(command, ...args),
  }},
}};
let menuExpanded = false;
let sessionOpened = false;
let newOpened = false;
let opened = false;
let browsed = false;
let started = false;
let entered = false;
const enabled = item => item && !item.disabled && item.getAttribute("aria-disabled") !== "true";
const ready = setInterval(() => {{
  const disclosure = document.getElementById("main-menu-disclosure");
  const conversationReady = document.getElementById("conversation-title") &&
    !document.getElementById("session-connection-recovery");
  if (!menuExpanded && conversationReady && enabled(disclosure)) {{
    if (disclosure.getAttribute("aria-expanded") !== "true") disclosure.click();
    menuExpanded = true;
  }}
  if (sessionOpened && !opened && !document.querySelector('[role="menu"]')) {{
    sessionOpened = false;
    newOpened = false;
  }}
  const session = [...document.querySelectorAll('[role="menubar"] button')]
    .find(b => b.textContent === "Session" && !b.closest("[hidden]"));
  if (menuExpanded && !sessionOpened && enabled(session)) {{
    sessionOpened = true;
    session.click();
  }}
  const newMenu = [...document.querySelectorAll('[role^="menuitem"]')]
    .find(item => item.textContent === "New (N)");
  if (sessionOpened && !newOpened && enabled(newMenu)) {{
    newOpened = true;
    newMenu.click();
  }}
  const workspace = [...document.querySelectorAll('[role^="menuitem"]')]
    .find(item => item.textContent === "Workspace session (W)");
  if (newOpened && !opened && enabled(workspace)) {{
    opened = true;
    workspace.click();
  }}
  const dialog = document.querySelector('[role="dialog"]');
  const browse = [...(dialog?.querySelectorAll("button") ?? [])].find(b => b.textContent === "Browse...");
  if (opened && !browsed && enabled(browse)) {{
    browsed = true;
    browse.click();
  }}
  const start = [...(dialog?.querySelectorAll("button") ?? [])].find(b => b.textContent === "Start");
  if (browsed && !started && enabled(start)) {{
    started = true;
    start.click();
  }}
  const editor = document.querySelector("textarea");
  if (started && editor && !editor.readOnly && !entered) {{
    entered = true;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(editor, "pending draft");
    editor.dispatchEvent(new Event("input", {{ bubbles: true }}));
  }}
  const button = [...document.querySelectorAll("button")].find(b => b.textContent === "Send");
  if (!editor || editor.readOnly || editor.value !== "pending draft" || !enabled(button)) {{
    location.hash = "waiting-" + [
      menuExpanded, sessionOpened, newOpened, opened, browsed, started, entered,
    ].join("-") + "-" + encodeURIComponent(document.body.textContent.slice(0, 1000));
    return;
  }}
  clearInterval(ready);
  location.hash = "ready";
}}, 25);
window.addEventListener("goldfinch:release-quit", () => {{
  const released = setInterval(() => {{
    const editor = document.querySelector("textarea");
    if (!editor || editor.readOnly || !document.body.textContent.includes("Hold preflight")) return;
    const drafts = Object.keys(localStorage).filter(key => key.startsWith("goldfinch:draft:"));
    clearInterval(released);
    location.hash = editor.value === "pending draft" &&
      drafts.some(key => JSON.parse(localStorage.getItem(key)).draft === "pending draft")
        ? "released" : "draft-lost";
  }}, 25);
}});
"#,
        serde_json::to_string(&root.join("project")).expect("serialize project path")
    )
}

fn run_preflight_cases() {
    let parent = isolated::parent();
    for ancestor in parent.ancestors() {
        for path in [
            "AGENTS.override.md",
            "AGENTS.md",
            "CLAUDE.md",
            ".agents\\skills",
        ] {
            assert!(
                !ancestor.join(path).exists(),
                "Fixture ancestry contains {path}"
            );
        }
    }
    let workspace = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("..")
        .join("..");
    let contracts = Command::new("bun")
        .args([
            "x",
            "--no-install",
            "vp",
            "run",
            "--no-cache",
            "contracts#build",
        ])
        .current_dir(workspace)
        .output()
        .expect("build contracts for preflight fixture");
    assert!(
        contracts.status.success(),
        "{}",
        String::from_utf8_lossy(&contracts.stderr)
    );
    let template = isolated::root_in(&parent, "goldfinch-preflight-template");
    let version = common::prepare_payload(&template);
    let template_package = template.join("package");
    common::guard_payload(&template_package);
    let web = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("..")
        .join("web");
    let build = Command::new("bun")
        .args(["x", "--no-install", "vp", "build", "--outDir"])
        .arg(template_package.join("app").join("frontend"))
        .arg("--emptyOutDir")
        .current_dir(web)
        .output()
        .expect("build preflight frontend");
    assert!(
        build.status.success(),
        "{}",
        String::from_utf8_lossy(&build.stderr)
    );
    fs::create_dir_all(template_package.join("data")).expect("create template data directory");
    fs::write(template_package.join("portable"), "").expect("mark template package portable");
    fs::write(template_package.join("app").join("manifest.json"), format!(
        r#"{{"formatVersion":1,"nativeApiVersion":1,"appVersion":"test","bunVersion":"{version}"}}"#
    )).expect("write template manifest");
    fs::copy(
        std::env::current_exe().expect("locate current test executable"),
        template_package.join("preflight-quit-test.exe"),
    )
    .expect("copy preflight test executable");
    for mode in [
        PreflightOutcome::Cancel,
        PreflightOutcome::Accept,
        PreflightOutcome::SwitchCancel,
        PreflightOutcome::SwitchAccept,
    ] {
        run_preflight_case(&parent, &template, mode);
    }
    cleanup::cleanup(&template, "preflight fixture template cleanup");
}

#[derive(Clone, Copy)]
enum PreflightOutcome {
    Cancel,
    Accept,
    SwitchCancel,
    SwitchAccept,
}

impl PreflightOutcome {
    fn name(self) -> &'static str {
        match self {
            Self::Cancel => "cancel",
            Self::Accept => "accept",
            Self::SwitchCancel => "switch cancel",
            Self::SwitchAccept => "switch accept",
        }
    }
}

#[test]
fn preflight_timeout_reports_case_and_last_stage() {
    if std::env::var_os(DIAGNOSTIC_ROOT).is_some() {
        report_stage("starting controlled fixture");
        report_stage("waiting for controlled fixture");
        thread::sleep(CHILD_LIMIT);
        return;
    }
    let root = isolated::root("goldfinch-preflight-diagnostic");
    let (status, output) = isolated::run(
        &root,
        &std::env::current_exe().expect("locate current test executable"),
        DIAGNOSTIC_ROOT,
        "preflight::preflight_timeout_reports_case_and_last_stage",
        // The limit must expire, but only after the child has reported its stages.
        Duration::from_secs(10),
    );
    assert!(
        status.is_none(),
        "controlled fixture did not time out:\n{output}"
    );
    assert!(output.contains("exceeded its"), "{output}");
    let context = failure_context(
        PreflightOutcome::SwitchCancel,
        &format!("{output}\n{STAGE_PREFIX}untrusted content"),
    );
    assert_eq!(
        context, "Preflight case: switch cancel; last stage: waiting for controlled fixture",
        "{output}"
    );
    cleanup::cleanup(&root, &output);
}

fn run_preflight_case(parent: &Path, template: &Path, mode: PreflightOutcome) {
    let accept = matches!(
        mode,
        PreflightOutcome::Accept | PreflightOutcome::SwitchAccept
    );
    let switch = matches!(
        mode,
        PreflightOutcome::SwitchCancel | PreflightOutcome::SwitchAccept
    );
    let root = isolated::root_in(parent, "goldfinch-preflight-quit-test");
    let events = switch.then(|| {
        fs::write(root.join("switch-pid"), std::process::id().to_string())
            .expect("write the switch requester PID");
        (switch_event("Ready"), switch_event("Canceled"))
    });
    if accept {
        fs::write(root.join("accept"), "yes").expect("select accepting preflight");
    }
    common::clone_payload(template, &root);
    let package = root.join("package");
    let agent = root.join("home").join("agent");
    fs::create_dir_all(agent.join("extensions")).expect("create test extensions directory");
    fs::create_dir_all(root.join("project")).expect("create test project");
    fs::write(
        agent.join("extensions").join("fixture.js"),
        r#"
export default (pi) => pi.on("input", async (_event, ctx) => {
  await ctx.ui.input("Hold preflight");
  return { action: "handled" };
});
"#,
    )
    .expect("write preflight test extension");
    fs::write(agent.join("models.json"), r#"{"providers":{"fixture":{"baseUrl":"http://127.0.0.1:1/v1","api":"openai-completions","apiKey":"fixture-key","models":[{"id":"fixture","name":"Fixture","contextWindow":128000,"maxTokens":1024}]}}}"#).expect("write test models");
    fs::write(
        agent.join("settings.json"),
        r#"{"defaultProvider":"fixture","defaultModel":"fixture"}"#,
    )
    .expect("write test settings");
    let executable = package.join("preflight-quit-test.exe");
    let environment = isolated::environment(&root);
    let (status, output) = isolated::run_with_env(
        &root,
        &executable,
        ROOT,
        "preflight::pending_preflight_reaches_confirmation_and_settles_on_quit",
        CHILD_LIMIT,
        Some(&environment),
    );
    let canceled = root.join("canceled").is_file();
    let accepted = root.join("accepted").is_file();
    let owner_released = fs::read_to_string(root.join("owner"))
        .is_ok_and(|owner| try_acquire(&owner).expect("check owner mutex").is_some());
    let signals = events
        .as_ref()
        .map(|(ready, canceled)| (switch_signaled(ready), switch_signaled(canceled)));
    let context = failure_context(mode, &output);
    assert!(
        status.is_some_and(|status| status.success()),
        "{context}\n{output}"
    );
    assert!(
        if accept { accepted } else { canceled },
        "{context}\n{output}"
    );
    assert!(owner_released, "The backend still holds the owner mutex");
    if let Some((ready, canceled)) = signals {
        assert_eq!((ready, canceled), (accept, !accept), "{output}");
    }
    cleanup::cleanup(&root, &output);
}

const SWITCH_REQUEST: u32 = 7284;

fn switch_event(outcome: &str) -> std::os::windows::io::OwnedHandle {
    use std::{os::windows::io::FromRawHandle, ptr};
    use windows_sys::Win32::System::Threading::CreateEventW;
    let name: Vec<u16> = format!(
        "Local\\Goldfinch.Desktop.Switch.{}.{SWITCH_REQUEST}.{outcome}",
        std::process::id()
    )
    .encode_utf16()
    .chain([0])
    .collect();
    // SAFETY: The event name is terminated and the optional security attributes are null.
    let handle = unsafe { CreateEventW(ptr::null(), 1, 0, name.as_ptr()) };
    assert!(!handle.is_null(), "cannot create the switch event");
    // SAFETY: CreateEventW returned a new owned handle.
    unsafe { std::os::windows::io::OwnedHandle::from_raw_handle(handle) }
}

fn switch_signaled(handle: &std::os::windows::io::OwnedHandle) -> bool {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::{
        Foundation::{WAIT_OBJECT_0, WAIT_TIMEOUT},
        System::Threading::WaitForSingleObject,
    };
    // SAFETY: The handle is live and the zero timeout does not block.
    match unsafe { WaitForSingleObject(handle.as_raw_handle(), 0) } {
        WAIT_OBJECT_0 => true,
        WAIT_TIMEOUT => false,
        _ => panic!(
            "Cannot inspect switch event: {}",
            std::io::Error::last_os_error()
        ),
    }
}

fn request_switch(window: windows_sys::Win32::Foundation::HWND, pid: u32) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        RegisterWindowMessageW, SMTO_ABORTIFHUNG, SendMessageTimeoutW,
    };
    let name: Vec<u16> = "Goldfinch.Desktop.Switch"
        .encode_utf16()
        .chain([0])
        .collect();
    // SAFETY: The message name is NUL-terminated.
    let message = unsafe { RegisterWindowMessageW(name.as_ptr()) };
    assert_ne!(message, 0, "cannot register the switch message");
    let mut result = 0;
    // SAFETY: The window is opaque and the message carries only numeric identifiers.
    let sent = unsafe {
        SendMessageTimeoutW(
            window,
            message,
            usize::try_from(pid).expect("process ID fits in a window parameter"),
            isize::try_from(SWITCH_REQUEST).expect("switch request fits in a window parameter"),
            SMTO_ABORTIFHUNG,
            u32::try_from(POSITIVE_WAIT.as_millis()).expect("send timeout fits in u32"),
            &raw mut result,
        )
    };
    assert_ne!(sent, 0, "cannot send the switch message");
    assert_eq!(result, 1, "the owner did not accept the switch");
}
