use super::*;

const ROOT: &str = "GOLDFINCH_PREFLIGHT_QUIT_TEST_ROOT";

#[test]
fn pending_preflight_reaches_confirmation_and_settles_on_quit() {
    if let Some(root) = std::env::var_os(ROOT) {
        let root = PathBuf::from(root);
        let worker_root = root.clone();
        run_test_desktop(&root, "preflight-quit", "PreflightQuit", move |handle| {
            let root = worker_root;
            let deadline = Instant::now() + Duration::from_secs(30);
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
            window.eval(preflight_script(&root)).unwrap();
            ready_endpoint(&handle, deadline);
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
            dialog::request_external_quit(window.hwnd().unwrap().0.cast());
            dialog::choose("1 locally saved draft", IDOK, Some(IDCANCEL), deadline);
            let dialog =
                dialog::wait_for_text("Conversations have work or pending messages", deadline);
            if root.join("accept").exists() {
                window
                    .eval(
                        r#"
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
"#,
                    )
                    .unwrap();
                wait_hash("accepted");
                fs::write(root.join("accepted"), "yes").unwrap();
                answer_dialog(dialog, IDOK);
                return;
            }
            answer_dialog(dialog, IDCANCEL);
            wait_hash("released");
            fs::write(root.join("canceled"), "yes").unwrap();
            bootstrap::request_quit(handle.clone(), handle.state()).unwrap();
            dialog::choose("1 locally saved draft", IDOK, Some(IDCANCEL), deadline);
            dialog::choose(
                "Conversations have work or pending messages",
                IDOK,
                Some(IDCANCEL),
                deadline,
            );
        });
        return;
    }

    run_preflight_cases();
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
let opened = false;
let browsed = false;
let started = false;
let entered = false;
const ready = setInterval(() => {{
  const newSession = [...document.querySelectorAll("button")].find(b => b.textContent === "New session");
  if (!opened && newSession && !newSession.disabled) {{
    opened = true;
    newSession.click();
  }}
  const dialog = document.querySelector('[role="dialog"]');
  const browse = [...(dialog?.querySelectorAll("button") ?? [])].find(b => b.textContent === "Browse...");
  if (opened && !browsed && browse && !browse.disabled) {{
    browsed = true;
    browse.click();
  }}
  const start = [...(dialog?.querySelectorAll("button") ?? [])].find(b => b.textContent === "Start");
  if (browsed && !started && start && !start.disabled) {{
    started = true;
    start.click();
  }}
  const editor = document.querySelector("textarea");
  if (editor && !editor.readOnly && !entered) {{
    entered = true;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(editor, "pending draft");
    editor.dispatchEvent(new Event("input", {{ bubbles: true }}));
  }}
  const button = [...document.querySelectorAll("button")].find(b => b.textContent === "Send");
  if (!editor || editor.readOnly || editor.value !== "pending draft" || !button || button.disabled) {{
    location.hash = "waiting-" + encodeURIComponent(document.body.textContent.slice(0, 1000));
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
    let parent = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .ancestors()
        .nth(4)
        .expect("test manifest must have a fourth ancestor")
        .to_path_buf();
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
    for mode in [PreflightOutcome::Cancel, PreflightOutcome::Accept] {
        run_preflight_case(&parent, mode);
    }
}

#[derive(Clone, Copy)]
enum PreflightOutcome {
    Cancel,
    Accept,
}

fn run_preflight_case(parent: &Path, mode: PreflightOutcome) {
    let accept = matches!(mode, PreflightOutcome::Accept);
    let root = isolated::root_in(parent, "goldfinch-preflight-quit-test");
    if accept {
        fs::write(root.join("accept"), "yes").expect("select accepting preflight");
    }
    let version = common::prepare_payload(&root);
    let package = root.join("package");
    common::guard_payload(&package);
    let web = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("..")
        .join("web");
    let build = Command::new("bun")
        .args(["x", "--no-install", "vp", "build", "--outDir"])
        .arg(package.join("app").join("frontend"))
        .arg("--emptyOutDir")
        .current_dir(web)
        .output()
        .expect("build preflight frontend");
    assert!(
        build.status.success(),
        "{}",
        String::from_utf8_lossy(&build.stderr)
    );
    let agent = root.join("home").join("agent");
    fs::create_dir_all(agent.join("extensions")).expect("create test extensions directory");
    fs::create_dir_all(root.join("project")).expect("create test project");
    fs::create_dir_all(package.join("data")).expect("create test data directory");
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
    fs::write(package.join("portable"), "").expect("mark test package portable");
    fs::write(package.join("app").join("manifest.json"), format!(
        r#"{{"formatVersion":1,"nativeApiVersion":1,"appVersion":"test","bunVersion":"{version}"}}"#
    )).expect("write test manifest");
    let executable = package.join("preflight-quit-test.exe");
    fs::copy(
        std::env::current_exe().expect("locate current test executable"),
        &executable,
    )
    .expect("copy preflight test executable");
    let environment = isolated::environment(&root);
    let (status, output) = isolated::run_with_env(
        &root,
        &executable,
        ROOT,
        "preflight::pending_preflight_reaches_confirmation_and_settles_on_quit",
        Duration::from_secs(45),
        Some(&environment),
    );
    let canceled = root.join("canceled").is_file();
    let accepted = root.join("accepted").is_file();
    let owner_released = fs::read_to_string(root.join("owner"))
        .is_ok_and(|owner| try_acquire(&owner).expect("check owner mutex").is_some());
    cleanup::cleanup(&root, &output);
    assert!(status.is_some_and(|status| status.success()), "{output}");
    assert!(if accept { accepted } else { canceled }, "{output}");
    assert!(owner_released, "The backend still holds the owner mutex");
}
