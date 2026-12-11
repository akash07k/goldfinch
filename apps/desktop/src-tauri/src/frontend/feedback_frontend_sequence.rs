use std::cell::RefCell;

use tauri::{Manager, State, ipc::CommandScope};
use webview2_com::Microsoft::Web::WebView2::Win32::{
    COREWEBVIEW2_SHARED_BUFFER_ACCESS_READ_WRITE, ICoreWebView2_2, ICoreWebView2_17,
    ICoreWebView2Environment12, ICoreWebView2SharedBuffer,
};
use windows_core::{Interface, PCWSTR, PWSTR};

use crate::{bootstrap::Bootstrap, feedback_sequence::SharedCounter};

thread_local! {
    static BUFFER: RefCell<Option<(u64, ICoreWebView2SharedBuffer)>> = const { RefCell::new(None) };
}

pub(super) fn reset() {
    BUFFER.with(|stored| {
        if let Some((_, buffer)) = stored.borrow_mut().take()
            // SAFETY: The buffer is owned by this UI-thread slot and is closed at most once.
            && let Err(error) = unsafe { buffer.Close() }
        {
            log::error!("Cannot close the feedback sequence buffer: {error}");
        }
    });
}

#[tauri::command]
pub(super) async fn feedback_share_sequence(
    bootstrap: State<'_, Bootstrap>,
    window: tauri::WebviewWindow,
    scope: CommandScope<String>,
    request: String,
) -> Result<(), String> {
    if request.len() != 36
        || !request
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit() || byte == b'-')
    {
        return Err("Invalid feedback sequence request.".into());
    }
    let snapshot = bootstrap.snapshot()?;
    super::authorize_frontend(&snapshot, &window, scope.allows())?;
    let document = bootstrap
        .feedback()
        .sequence_document()
        .map_err(|error| error.to_string())?;
    let origins = scope.allows().clone();
    let app = window.app_handle().clone();
    let (sender, mut receiver) = tauri::async_runtime::channel(1);
    window
        .with_webview(move |webview| {
            let result = (|| {
                let bootstrap = app.state::<Bootstrap>();
                // SAFETY: with_webview supplies a live controller on the WebView thread.
                let view = unsafe { webview.controller().CoreWebView2() }
                    .map_err(|error| error.to_string())?;
                let mut source = PWSTR::null();
                // SAFETY: The WebView is live and source is writable output storage.
                unsafe { view.Source(&raw mut source) }.map_err(|error| error.to_string())?;
                let url = tauri::Url::parse(&webview2_com::take_pwstr(source))
                    .map_err(|error| error.to_string())?;
                super::authorize_frontend_url(
                    &bootstrap.snapshot()?,
                    &url,
                    &origins,
                    snapshot.endpoint.as_deref(),
                )?;
                if bootstrap
                    .feedback()
                    .sequence_document()
                    .map_err(|e| e.to_string())?
                    != document
                {
                    return Err("The feedback document is no longer active".to_owned());
                }
                let buffer = BUFFER.with(|stored| -> Result<_, String> {
                    if let Some((existing, buffer)) = &*stored.borrow() {
                        if *existing != document {
                            return Err("The feedback buffer is no longer active".to_owned());
                        }
                        return Ok(buffer.clone());
                    }
                    let view = view
                        .cast::<ICoreWebView2_2>()
                        .map_err(|error| error.to_string())?;
                    // SAFETY: The live WebView is accessed on its owning thread.
                    let environment = unsafe { view.Environment() }
                        .and_then(|environment| environment.cast::<ICoreWebView2Environment12>())
                        .map_err(|error| error.to_string())?;
                    let size = u64::try_from(size_of::<u64>())
                        .map_err(|_| "Feedback counter size is unsupported".to_owned())?;
                    // SAFETY: The live environment creates a new buffer of the requested size.
                    let buffer = unsafe { environment.CreateSharedBuffer(size) }
                        .map_err(|error| error.to_string())?;
                    let mut handle = windows_legacy::Win32::Foundation::HANDLE::default();
                    // SAFETY: The buffer is live and handle is writable output storage.
                    unsafe { buffer.FileMappingHandle(&raw mut handle) }
                        .map_err(|error| error.to_string())?;
                    // SAFETY: The buffer is newly created and has not yet been posted to script.
                    // The frontend accesses the shared counter with 64-bit Atomics operations.
                    let shared = unsafe { SharedCounter::map_new(handle.0.cast()) }
                        .map_err(|error| error.to_string())?;
                    bootstrap
                        .feedback()
                        .install_sequence(document, shared)
                        .map_err(|error| error.to_string())?;
                    *stored.borrow_mut() = Some((document, buffer.clone()));
                    Ok(buffer)
                })?;
                let metadata = serde_json::json!({
                    "type": "goldfinch-feedback-sequence",
                    "document": document.to_string(),
                    "request": request,
                })
                .to_string();
                let metadata: Vec<u16> = metadata.encode_utf16().chain([0]).collect();
                // SAFETY: The view and buffer are live, and metadata is NUL-terminated UTF-16.
                unsafe {
                    view.cast::<ICoreWebView2_17>().and_then(|view| {
                        view.PostSharedBufferToScript(
                            &buffer,
                            COREWEBVIEW2_SHARED_BUFFER_ACCESS_READ_WRITE,
                            PCWSTR(metadata.as_ptr()),
                        )
                    })
                }
                .map_err(|error| format!("Cannot share the feedback sequence: {error}"))
            })();
            if let Err(error) = sender.try_send(result) {
                log::warn!("Cannot report feedback sequence result: {error}");
            }
        })
        .map_err(|error| format!("Cannot access the WebView: {error}"))?;
    receiver
        .recv()
        .await
        .ok_or_else(|| "Feedback sequence request was interrupted.".to_owned())?
}
